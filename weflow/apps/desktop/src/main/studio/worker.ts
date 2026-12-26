import { spawn } from 'node:child_process'
import { iterateJsonlLines } from './jsonlLineReader.ts'
import { existsSync } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Conversation, JobProgress, Library, Scope } from '../../shared/studio.ts'
import { parseTranscript, type TextConversation } from '../../shared/transcript.ts'

export type SourceFile = {
  session: Conversation
  path?: string
  inline?: TextConversation
  manifest?: string | false
  signature: string
}
type Inspected = Omit<Conversation, 'id'> & { index: number; error?: string }
type Written = { file: string; count: number; issues: number }
export type Worker = { executable: string; args: string[] }

export function isManifest(path: string) {
  return /(?:^|\.)media-manifest\.json$/i.test(basename(path))
}

export function workerCommand(resources: string, devRoot?: string): Worker {
  const name = process.platform === 'win32' ? 'archive-worker.exe' : 'archive-worker'
  const executable = join(resources, 'worker', name)
  if (!devRoot || existsSync(executable)) return { executable, args: [] }
  return { executable: process.env.STUDIO_PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
    args: ['-X', 'utf8', join(devRoot, 'archive_worker.py')] }
}

/** No shell, filenames in arguments or local web server. Results travel over the worker pipe. */
export function invoke<T>(worker: Worker, input: object, signal?: AbortSignal, step?: (p: JobProgress) => void): Promise<T> {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = spawn(worker.executable, worker.args, {
      windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, PYTHONUTF8: '1' }
    })
    let result: T | undefined, message = ''
    const stop = () => { child.kill() }
    signal?.addEventListener('abort', stop, { once: true })
    const consume = async () => {
      for await (const line of iterateJsonlLines(child.stdout)) {
        if (!line.startsWith('{')) continue
        const data = JSON.parse(line)
        if (data.progress) step?.(data.progress)
        if (data.error) message = data.error
        if (data.result) result = data.result
      }
    }
    const drained = consume().catch(() => { message = '本地处理模块返回了无效的响应。' })
    child.once('error', () => { message = '本地处理模块不可用，请检查安装文件。' })
    child.stdin.on('error', () => { message = '本地处理模块未能读取请求。' })
    child.once('close', async code => {
      await drained
      signal?.removeEventListener('abort', stop)
      if (signal?.aborted) reject(signal.reason)
      else if (code === 0 && result !== undefined) resolve(result)
      else reject(Error(message || '本地处理模块已退出，请检查文件或重试。'))
    })
    child.stdin.end(JSON.stringify(input))
  })
}

async function signature(path: string) {
  const info = await stat(path)
  if (!info.isFile()) throw Error('请选择消息文件。')
  return info.size + '/' + info.mtimeMs
}

export class LocalLibrary {
  files = new Map<string, SourceFile>()
  worker: Worker
  constructor(worker: Worker) { this.worker = worker }

  nativeLibrary(cacheDir?: string): Promise<Library> {
    return invoke<Library>(this.worker, { action: 'native-library', cacheDir })
  }

  nativeCached(cacheDir: string): Promise<Library> {
    return invoke<Library>(this.worker, { action: 'native-cached', cacheDir })
  }

  list(warnings: string[] = []): Library {
    return { items: [...this.files.values()].map(file => file.session), warnings }
  }

  addText(name: string, text: string, verbatim = false, path?: string, sig = '') {
    const inline = parseTranscript(name, text, verbatim)
    const id = (path && [...this.files.values()].find(file => file.path === path)?.session.id) || randomUUID()
    const dates = inline.messages.map(m => m.timestamp?.slice(0, 10)).filter(Boolean).sort()
    const session: Conversation = {
      id, name: inline.meta.name, textOnly: true, count: inline.messages.length, kind: inline.meta.type === 'group' ? 'group' : 'direct',
      firstDate: dates[0], lastDate: dates.at(-1), filename: path ? basename(path) : inline.meta.name + ' · 粘贴文本',
      missingDates: inline.messages.length - dates.length
    }
    this.files.set(id, { session, path, signature: sig, inline })
    return this.list()
  }

  async add(files: string[]): Promise<Library> {
    const paths: string[] = [], warnings: string[] = []
    const signatures: string[] = []
    for (const raw of new Set(files)) {
      if (!['.json', '.jsonl', '.txt'].includes(extname(raw).toLowerCase()) || isManifest(raw)) {
        warnings.push('已跳过 ' + basename(raw) + '，请选择 JSON、JSONL 或 TXT 聊天文件。')
        continue
      }
      try {
        const path = await realpath(raw)
        const sig = await signature(path)
        if (extname(raw).toLowerCase() === '.txt') {
          if (Number(sig.split('/')[0]) > 8 * 1024 * 1024) {
            warnings.push(basename(raw) + ' 超过 8 MB，请分段导入。')
            continue
          }
          const text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(path))
          this.addText(basename(raw, extname(raw)).slice(0, 100), text, false, path, sig)
          continue
        }
        signatures.push(sig)
        paths.push(path)
      } catch { warnings.push(basename(raw) + ' 无法读取。') }
    }
    if (!paths.length) return this.list(warnings)
    const items = await invoke<Inspected[]>(this.worker, { action: 'inspect', paths })
    for (const { index, error, ...metadata } of items) {
      const path = paths[index]
      if (error) { warnings.push(basename(path) + ' · ' + error); continue }
      const previous = [...this.files.values()].find(file => file.path === path)
      const id = previous?.session.id || randomUUID()
      const session = { ...metadata, id, filename: basename(path) }
      const manifest = metadata.manifest ? join(dirname(path), metadata.manifest) : undefined
      this.files.set(id, { path, signature: signatures[index], session, manifest })
    }
    return this.list(warnings)
  }

  async manifest(id: string, value: string | false) {
    const file = this.files.get(id)
    if (!file?.path || file.inline) throw Error('请重新选择文件会话。')
    if (value) await invoke(this.worker, { action: 'manifest', path: value })
    file.manifest = value
    file.session.manifest = value ? basename(value) : ''
    return this.list()
  }

  async convert(file: SourceFile, scope: Scope, out: string, signal: AbortSignal, step: (p: JobProgress) => void) {
    if (file.path && file.signature !== await signature(file.path)) throw Error('源文件已更新，请重新添加。')
    return invoke<Written>(this.worker, {
      action: 'convert', source: file.inline ? undefined : file.path, inline: file.inline, out, manifest: file.manifest,
      scope: { ...scope, ids: undefined }
    }, signal, step)
  }
}
