import { randomUUID } from 'node:crypto'
import { mkdir, open } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { INTEGRATION_CATALOG, type IntegrationCapability, type IntegrationTask } from '../../shared/integration.ts'
import { gatewayFormat, type Conversation, type JobProgress, type Library, type Scope } from '../../shared/studio.ts'
import { inspectEndpoint } from './diagnostics.ts'
import type { IntegrationArtifact } from '../integration-artifacts.ts'

const errors: Record<string, string> = {
  SERVICE_STOPPED: '请在 WeFlow 的数据集成中心开启服务。',
  UNAUTHORIZED: '凭据无效，请使用数据集成中心生成的应用凭据。',
  AUTHORIZATION_REVOKED: '应用授权已过期或被撤销，请在 WeFlow 重新授权。',
  ACCOUNT_NOT_ACTIVE: '请在 WeFlow 中切换到授权时使用的账号。',
  APPLICATION_LOCKED: '请解锁 WeFlow 后重试。',
  ACCOUNT_CONTEXT_CHANGED: 'WeFlow 账号已切换，请重新连接。',
  CAPABILITY_UNAVAILABLE: '当前 WeFlow 版本或账号不支持此操作。',
  SCOPE_DENIED: '请在 WeFlow 授予「会话列表」和「后台聊天导出」权限。',
  CONVERSATION_DENIED: '所选会话超出授权范围，请调整 WeFlow 授权或重新选择。',
  TIME_RANGE_DENIED: '日期超出授权范围，请调整时间或选择全部授权时间。',
  CURSOR_INVALID: '会话列表已更新，请重新加载。',
  EXPORT_FILE_LIMIT: '本次附件过多，请缩短日期范围或分批导出。',
  TASK_LIMIT: '请先在 WeFlow 数据集成中心检查任务数量，清理不再需要的旧任务后再试。',
  TASK_DEADLINE: 'WeFlow 导出超时，请缩短时间范围后重试。',
  RATE_LIMITED: 'WeFlow 暂时限制了请求频率，请稍后重试。',
  EXPORT_FAILED: 'WeFlow 导出失败，请在数据集成中心查看任务详情。',
  NOT_FOUND: '请确认填入的是 WeFlow 数据集成中心的服务端口。',
  INVALID_FORMAT: '当前版本的 WeFlow 不支持这个导出格式。',
  BACKEND_UNAVAILABLE: 'WeFlow 服务暂不可用，请确认已登录对应账号并开启数据集成服务。'
}

function upstreamError(code: string) {
  return Error(errors[code] || 'WeFlow 未能完成请求，请检查数据集成中心里的应用权限和任务状态。')
}

function invalid(): never {
  throw Error('无法识别 WeFlow 的响应，请检查服务端口与版本。')
}

export function artifactPath(root: string, name: string) {
  const pieces = typeof name === 'string' ? name.split('/') : []
  if (!pieces.length || pieces.length > 18 || pieces.some(s => !s || s === '.' || s === '..' ||
    /[<>:"\\|?*\x00-\x1f]|[. ]$/.test(s) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s))) {
    throw Error('WeFlow 返回了无效的导出文件名。')
  }
  return join(root, ...pieces)
}

type Step = (progress: JobProgress) => void
type Page = { data: { items: { id: string; displayName?: string; kind?: string | number }[]; nextCursor?: string } }
type Output = { files: IntegrationArtifact[]; progress?: IntegrationTask['progress'] }

/** Public WeFlow-Lite integration client. User-provided credentials never leave loopback. */
export class WeFlow {
  readonly port: number
  #token: string

  constructor(port: number, token: string) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('请填写 1024 至 65535 之间的本机端口。')
    if (typeof token !== 'string' || !/^[!-~]{1,2048}$/.test(token.trim())) throw Error('请粘贴 WeFlow 的应用凭据。')
    this.#token = token.trim()
    this.port = port
  }

  async request(path: string, body?: object, signal?: AbortSignal, file = false): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      signal?.throwIfAborted()
      const timeout = AbortSignal.timeout(file ? 300000 : 65000)
      let response: Response
      try {
        response = await fetch(`http://127.0.0.1:${this.port}/v1/${path}`, {
          method: body ? 'POST' : 'GET', redirect: 'error', cache: 'no-store',
          headers: { Authorization: 'Bearer ' + this.#token, 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout
        })
      } catch {
        signal?.throwIfAborted()
        throw Error('无法连接本机 WeFlow。请检查「数据集成中心」的服务开关和端口。')
      }
      if (response.ok) return response
      const { error } = await response.json().catch(() => ({})) as { error?: { code?: string } }
      const code = error?.code || (response.status === 401 ? 'UNAUTHORIZED' : 'NOT_FOUND')
      if (code !== 'RATE_LIMITED' || attempt >= 12) throw upstreamError(code)
      await delay(5000, undefined, { signal })
    }
  }

  private async json<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
    const response = await this.request(path, body, signal)
    if (!response.headers.get('content-type')?.includes('application/json')) invalid()
    try { return await response.json() as T } catch { return invalid() }
  }

  async library(): Promise<Library> {
    const endpoint = await inspectEndpoint(this.port)
    if (endpoint !== 'weflow') {
      throw Error(endpoint === 'other' ? '该端口没有返回 WeFlow 数据集成服务的授权提示，请核对端口。' :
        'WeFlow 服务未就绪，请先检查启动状态。')
    }
    const { capabilities } = await this.json<{ capabilities: IntegrationCapability[] }>('capabilities')
    if (!Array.isArray(capabilities)) invalid()
    const allowed = ['conversations.list', 'exports.start'].map(name => {
      const capability = capabilities.find(c => c.operation === name)
      if (!capability) throw upstreamError('SCOPE_DENIED')
      if (!capability.available) throw upstreamError(capability.reason || 'CAPABILITY_UNAVAILABLE')
      return capability
    })
    const schema = allowed[1].inputSchema || INTEGRATION_CATALOG.find(c => c.operation === 'exports.start')!.inputSchema
    const properties = schema.properties as { format?: { enum: string[] } } | undefined
    const formats = properties?.format?.enum
    if (!Array.isArray(formats)) invalid()
    const items = new Map<string, Conversation>(), seen = new Set<string>()
    let cursor = ''
    do {
      if (seen.has(cursor)) throw Error('WeFlow 返回了重复的会话分页，请重试。')
      seen.add(cursor)
      const { data } = await this.json<Page>('query', {
        operation: 'conversations.list', input: { limit: 200, ...(cursor ? { cursor } : {}) }
      })
      if (!Array.isArray(data?.items) || (data.nextCursor && typeof data.nextCursor !== 'string')) invalid()
      for (const row of data.items) {
        if (!row || typeof row.id !== 'string' || !row.id) invalid()
        const kind = row.kind === 2 || row.kind === 'group' || row.id.endsWith('@chatroom') ? 'group'
          : row.kind === 3 || row.kind === 'official' || row.id.startsWith('gh_') ? 'official' : 'direct'
        items.set(row.id, { id: row.id, name: String(row.displayName || row.id), kind })
      }
      // Authorization may filter every item in a page without exhausting the cursor.
      cursor = data.nextCursor || ''
    } while (cursor)
    return { items: [...items.values()], formats, port: this.port, warnings: [] }
  }

  async export(scope: Scope, folder: string, signal: AbortSignal, step: Step) {
    const format = gatewayFormat(scope.format)
    const input = {
      conversationIds: scope.ids, format, media: scope.media,
      startTimeUnixMs: scope.startTimeUnixMs, endTimeUnixMs: scope.endTimeUnixMs,
      voiceTranscripts: scope.transcribe && !['html', 'csv'].includes(scope.format)
    }
    const receipt = { operation: 'exports.start', input, idempotencyKey: randomUUID() }
    step({ phase: 'request' })
    // Obtain the task ID even when cancellation arrives while a job is being accepted.
    let task = await this.json<IntegrationTask>('tasks', receipt)
    if (!/^[a-f0-9-]{36}$/.test(task?.id)) invalid()
    const taskPath = 'tasks/' + task.id
    try {
      while (task.state === 'queued' || task.state === 'running') {
        signal.throwIfAborted()
        step({ phase: task.state === 'queued' ? 'queue' : 'export',
          count: task.progress?.messages, media: task.progress?.mediaSaved })
        await delay(850, undefined, { signal })
        task = await this.json<IntegrationTask>(taskPath, undefined, signal)
        if (!task || taskPath !== 'tasks/' + task.id) invalid()
      }
    } catch (error) {
      if (signal.aborted) {
        try { await this.json(taskPath + '/cancel', {}) }
        catch { throw Error('已停止本地处理，未能确认 WeFlow 的取消请求，请检查数据集成中心。') }
      }
      throw error
    }
    if (task.state !== 'completed' && task.state !== 'partial') {
      throw upstreamError(task.errorCode ?? 'EXPORT_FAILED')
    }
    const result = await this.json<Output>(taskPath + '/result', undefined, signal)
    if (!Array.isArray(result?.files) || result.files.length > 20000) invalid()
    if (!result.files.length) throw Error('选定时段没有可导出的内容，请更换时间范围。')
    const paths: string[] = []
    for (const artifact of result.files) {
      signal.throwIfAborted()
      if (!/^[a-f0-9]{64}$/.test(artifact.id) || !Number.isSafeInteger(artifact.size) || artifact.size < 0) invalid()
      const path = artifactPath(folder, artifact.name)
      const progress = result.progress ?? task.progress
      step({ phase: 'download', current: paths.length + 1, total: result.files.length,
        count: progress?.messages, media: progress?.mediaSaved, fraction: paths.length / result.files.length })
      await mkdir(dirname(path), { recursive: true })
      const response = await this.request(taskPath + '/files/' + artifact.id, undefined, signal, true)
      if (!response.body || Number(response.headers.get('content-length')) !== artifact.size ||
          !response.headers.get('content-type')?.includes('application/octet-stream')) invalid()
      const handle = await open(path, 'wx')
      try {
        let bytes = 0
        const reader = response.body.getReader()
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          bytes += value.byteLength
          if (bytes > artifact.size) invalid()
          await handle.writeFile(value)
        }
        if (bytes !== artifact.size) throw Error('WeFlow 导出文件不完整，请重试。')
      } finally { await handle.close() }
      paths.push(path)
    }
    return { paths, partial: task.state === 'partial', progress: result.progress ?? task.progress }
  }
}
