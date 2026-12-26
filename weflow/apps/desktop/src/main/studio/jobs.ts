import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { exportTaskFolder } from '../../renderer/src/features/export/export-center-model.ts'
import { chatExportBaseName } from '../../shared/chat-export-files.ts'
import { checkScope, type Conversation, type JobProgress, type Library, type Receipt, type Scope } from '../../shared/studio.ts'
import { invoke, LocalLibrary } from './worker.ts'

type Update = (state: JobProgress) => void
type NativeBatch = {
  written: { id: string; file: string; count: number; issues: number }[]
  count: number; issues: number; partial: boolean; warnings: string[]
}
type IncrementalResult = {
  file: string; count: number; conversations: number; issues: number
  added: number; updated: number; unchanged: number; synced: number; archiveDb: string; archiveDir: string
}

export class ExportSession {
  local: LocalLibrary
  destination: string
  supportsOcr: boolean
  cacheDir?: string
  native?: Library
  receipts = new Map<string, Receipt>()
  job?: AbortController

  constructor(local: LocalLibrary, directory: string, ocr: boolean, cacheDir?: string) {
    this.local = local
    this.destination = directory
    this.supportsOcr = ocr
    this.cacheDir = cacheDir
  }

  async readNative() {
    const library = await this.local.nativeLibrary(this.cacheDir)
    this.native = library
    return library
  }

  async readNativeCached() {
    if (!this.cacheDir) return { items: [], warnings: [] }
    const library = await this.local.nativeCached(this.cacheDir)
    this.native = library
    return library
  }

  async run(input: Scope, step: Update) {
    if (this.job) throw Error('已有导出任务正在进行。')
    const native = input.source === 'native'
    const rows = native ? this.native?.items ?? [] : this.local.list().items
    const byId = new Map(rows.map(item => [item.id, item]))
    const scope = checkScope(input, new Set(byId.keys()), this.supportsOcr)
    if (native && !this.native) throw Error('请先读取本机微信会话。')
    const accountIds = native ? [...new Set(scope.ids.map(id => id.split(':')[1]))] : []
    if (accountIds.length > 1) throw Error('多个微信账号请分开选择、分别导出；每次只能处理一个账号。')
    const selected = scope.ids.map(id => byId.get(id)!)
    const destination = this.destination
    this.job = new AbortController()
    const { signal } = this.job
    let temp: string | undefined

    const progress = (p: JobProgress) => {
      const total = p.total || 1
      const fraction = p.phase === 'messages' ? 0.12 + 0.76 * (p.current || 0) / total
        : p.phase === 'writing' ? 0.72 : p.phase === 'export' ? 0.08
        : p.phase === 'insights' ? 0.92 : p.phase === 'finish' ? 0.99 : undefined
      step({ ...p, fraction })
    }

    try {
      await mkdir(destination, { recursive: true })
      temp = await mkdtemp(join(destination, '.studio-'))

      // Default native path: keep one SQLite warehouse and rewrite the same readable
      // file.  The timestamped-copy path below remains an explicit full-export option.
      if (native && scope.incremental !== false) {
        const archiveBase = join(destination, '微信增量归档')
        const report: Receipt = {
          id: randomUUID(), folder: '', count: 0, sessions: 0, files: 0, issues: 0,
          partial: false, format: scope.format, time: Date.now(), warnings: [], incremental: true
        }
        const result = await invoke<IncrementalResult>(this.local.worker, {
          action: 'native-incremental', ids: scope.ids, archiveDir: archiveBase, work: join(temp, 'native-work'),
          cacheDir: this.cacheDir, scope: { ...scope, ids: undefined, incremental: undefined }
        }, signal, progress)
        report.count = result.count
        report.issues = result.issues
        report.sessions = result.conversations
        report.added = result.added
        report.updated = result.updated
        report.unchanged = result.unchanged
        report.main = result.file
        report.archiveDb = result.archiveDb
        report.folder = result.archiveDir
        report.files = (await readdir(result.archiveDir, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile()).length
        report.time = Date.now()
        this.remember(report)
        step({ phase: 'finish', fraction: 1, count: report.count })
        return report
      }

      const output = join(temp, 'result')
      await mkdir(output)
      const report: Receipt = {
        id: randomUUID(), folder: '', count: 0, sessions: 0, files: 0,
        issues: 0, partial: false, format: scope.format, time: Date.now(), warnings: []
      }
      const convert = async (conversations: Conversation[]) => {
        for (const [index, item] of conversations.entries()) {
          signal.throwIfAborted()
          const file = this.local.files.get(item.id)!
          const multi = selected.length > 1 || conversations.length > 1
          const dir = multi ? join(output, String(index + 1).padStart(3, '0') + '-' + chatExportBaseName(item.name)) : output
          try {
            const written = await this.local.convert(file, scope, dir, signal, p => {
              const n = (p.current || 0) / (p.total || 1)
              const scale = scope.insights ? 0.7 : 0.98
              const fraction = p.phase === 'insights' ? scale + n * 0.29 : n * scale
              step({ ...p, fraction: (index + fraction) / selected.length, detail: item.name, count: report.count })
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

      if (native) {
        const result = await invoke<NativeBatch>(this.local.worker, {
          action: 'native-export', ids: scope.ids, out: output, work: join(temp, 'native-work'),
          cacheDir: this.cacheDir, scope: { ...scope, ids: undefined, incremental: undefined }
        }, signal, p => {
          step({ ...p, fraction: p.phase === 'messages' ? 0.12 + 0.76 * (p.current || 0) / (p.total || 1) : undefined,
            count: report.count + (p.phase === 'messages' ? p.current || 0 : 0) })
        })
        report.count = result.count
        report.issues = result.issues
        report.sessions = result.written.length
        report.partial = result.partial
        report.warnings.push(...result.warnings)
        if (selected.length === 1 && result.written[0]?.file) report.main = result.written[0].file
      } else {
        await convert(selected)
      }
      if (!report.sessions) throw Error(report.warnings[0] || '没有符合条件的聊天记录。')
      step({ phase: 'finish', fraction: 1, count: report.count })
      const files = (await readdir(output, { recursive: true, withFileTypes: true })).filter(f => f.isFile())
      report.files = files.length
      if (!native && scope.media.includes('image')) {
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
      this.remember(report)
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

  private remember(report: Receipt) {
    this.receipts.set(report.id, report)
    if (this.receipts.size > 50) this.receipts.delete(this.receipts.keys().next().value!)
  }
}
