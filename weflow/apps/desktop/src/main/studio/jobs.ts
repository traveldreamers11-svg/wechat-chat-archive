import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, extname, join, relative } from 'node:path'
import { exportTaskFolder } from '../../renderer/src/features/export/export-center-model.ts'
import { chatExportBaseName } from '../../shared/chat-export-files.ts'
import { CHAT_EXPORT_OFFERED_FORMATS } from '../../shared/chat-export-formats.ts'
import { checkScope, gatewayFormat, type Conversation, type JobProgress, type Library, type Receipt, type Scope } from '../../shared/studio.ts'
import { isManifest, LocalLibrary } from './worker.ts'
import { WeFlow } from './weflow.ts'

type Update = (state: JobProgress) => void

export class ExportSession {
  local: LocalLibrary
  destination: string
  supportsOcr: boolean
  service?: WeFlow
  remote: Library = { items: [], warnings: [] }
  receipts = new Map<string, Receipt>()
  job?: AbortController

  constructor(local: LocalLibrary, directory: string, ocr: boolean) {
    this.local = local
    this.destination = directory
    this.supportsOcr = ocr
  }

  async connect(service: WeFlow) {
    const library = await service.library()
    this.service = service
    this.remote = library
    return library
  }

  disconnect() {
    this.remote = { items: [], warnings: [] }
    this.service = undefined
  }

  async run(input: Scope, step: Update) {
    if (this.job) throw Error('已有导出任务正在进行。')
    const live = input.source === 'weflow'
    const rows = live ? this.remote.items : this.local.list().items
    const byId = new Map(rows.map(item => [item.id, item]))
    const scope = checkScope(input, new Set(byId.keys()), this.supportsOcr)
    if (live && (!this.service || !this.remote.formats?.includes(gatewayFormat(scope.format)))) {
      throw Error('请重新连接 WeFlow，并检查可用的导出格式。')
    }
    const selected = scope.ids.map(id => byId.get(id)!)
    const destination = this.destination
    this.job = new AbortController()
    const { signal } = this.job
    let temp: string | undefined
    try {
      await mkdir(destination, { recursive: true })
      temp = await mkdtemp(join(destination, '.studio-'))
      const output = join(temp, 'result')
      await mkdir(output)
      const report: Receipt = {
        id: randomUUID(), folder: '', count: 0, sessions: 0, files: 0,
        issues: 0, partial: false, format: scope.format, time: Date.now(), warnings: []
      }
      const convert = async (library: LocalLibrary, conversations: Conversation[], offset: number) => {
        for (const [index, item] of conversations.entries()) {
          signal.throwIfAborted()
          const file = library.files.get(item.id)!
          const multi = selected.length > 1 || conversations.length > 1 || offset > 0
          const dir = multi ? join(output, String(index + offset + 1).padStart(3, '0') + '-' + chatExportBaseName(item.name)) : output
          try {
            const written = await library.convert(file, scope, dir, signal, p => {
              const n = (p.current || 0) / (p.total || 1)
              const scale = scope.insights ? 0.7 : 0.98
              const fraction = p.phase === 'insights' ? scale + n * 0.29 : n * scale
              step({ ...p, fraction: (index + offset + fraction) / selected.length,
                detail: item.name, count: report.count })
            })
            report.count += written.count
            report.issues += written.issues
            report.sessions++
            if (!multi) report.main = written.file
          } catch (error) {
            signal.throwIfAborted()
            if (!multi) throw error
            await rm(dir, { recursive: true, force: true })
            report.partial = true
            report.warnings.push(item.name + ' · ' + (error instanceof Error ? error.message : '处理失败'))
          }
        }
      }

      if (!live) {
        await convert(this.local, selected, 0)
      } else {
        const requiresArchive = scope.format === 'html' || scope.format === 'csv'
        // The integration service accepts a maximum of 100 conversation IDs per task.
        for (let offset = 0; offset < selected.length; offset += 100) {
          signal.throwIfAborted()
          const ids = scope.ids.slice(offset, offset + 100)
          const batch = '批次-' + String(1 + offset / 100).padStart(2, '0')
          const download = requiresArchive ? join(temp, batch) : selected.length > 100 ? join(output, batch) : output
          const result = await this.service!.export({ ...scope, ids }, download, signal, p => step({
            ...p, detail: selected.length > 100 ? batch : undefined,
            count: report.count + (p.count || 0)
          }))
          report.partial ||= result.partial
          if (result.partial) report.warnings.push('WeFlow 仅完成了部分内容，请核对媒体附件和原任务。')
          if (requiresArchive) {
            const library = new LocalLibrary(this.local.worker)
            const json = result.paths.filter(path => extname(path).toLowerCase() === '.json' &&
              !isManifest(path) &&
              !relative(download, path).split(/[\\/]/).slice(0, -1).includes('media'))
            const list = await library.add(json)
            if (!list.items.length) throw Error('未收到可读取的 ChatLab 消息文件，请查看 WeFlow 任务。')
            if (list.warnings.length) {
              report.partial = true
              report.warnings.push(...list.warnings)
            }
            if (list.items.length < ids.length) {
              report.partial = true
              report.warnings.push('部分会话没有可读取的消息文件。')
            }
            const before = report.issues
            await convert(library, list.items, offset)
            report.issues = Math.max(report.issues, before + (result.progress?.mediaFailed || 0))
          } else {
            report.issues += result.progress?.mediaFailed || 0
            report.count += result.progress?.messages || 0
            report.sessions += ids.length
            const ext = CHAT_EXPORT_OFFERED_FORMATS.find(f => f.id === gatewayFormat(scope.format))?.extension
            const main = result.paths.find(path => extname(path).toLowerCase() === '.' + ext && !isManifest(path) &&
              !relative(download, path).split(/[\\/]/).slice(0, -1).includes('media'))
            if (selected.length === 1 && main && ['html', 'xlsx', 'txt', 'md', 'json', 'csv'].includes(ext || '')) {
              report.main = relative(output, main)
            }
          }
        }
      }
      if (!report.sessions) throw Error(report.warnings[0] || '没有符合条件的聊天记录。')
      step({ phase: 'finish', fraction: 1, count: report.count })
      const files = (await readdir(output, { recursive: true, withFileTypes: true })).filter(f => f.isFile())
      report.files = files.length
      // Count the actual output files, not image-message placeholders or the server's aggregate media count.
      if (scope.media.includes('image')) {
        report.imageFiles = files.filter(f => /\.(?:jpe?g|png|gif|bmp|webp|heic|heif|avif|tiff?)$/i.test(f.name)).length
      }
      if (!report.files) throw Error('未生成文件，请核对选中的会话和时间。')
      const now = new Date()
      const taken = new Set<string>()
      let folder = exportTaskFolder(destination, selected, now)
      while (existsSync(folder)) {
        taken.add(folder)
        folder = exportTaskFolder(destination, selected, now, taken)
      }
      signal.throwIfAborted()
      if (dirname(folder) !== destination) throw Error('请选择有效的保存位置。')
      await rename(output, folder)
      report.folder = folder
      report.time = Date.now()
      this.receipts.set(report.id, report)
      if (this.receipts.size > 50) this.receipts.delete(this.receipts.keys().next().value!)
      return report
    } finally {
      try {
        // Only the unique staging directory created for this operation is removed.
        if (temp && dirname(temp) === destination && basename(temp).startsWith('.studio-')) {
          await rm(temp, { recursive: true, force: true, maxRetries: 3 })
        }
      } finally { this.job = undefined }
    }
  }
}
