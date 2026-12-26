import { open, lstat } from 'node:fs/promises'
import { release } from 'node:os'
import { join } from 'node:path'
import { createConnection } from 'node:net'
import type { ConnectionReport, HealthStep } from '../../shared/studio.ts'

// Read only known startup outcomes. No account fields, error payloads, paths or IDs are returned.
const stages = new Map<string, string>([
  ['startup_runtime_verify', '运行组件检查'], ['startup_watch_handshake', '启动握手'],
  ['startup_data_host_launch', '启动数据进程'], ['startup_data_host_parent', '数据进程环境检查'],
  ['startup_data_host_handshake', '数据进程握手'], ['startup_engine_hello', '引擎就绪']
])
const valid = new Set(['started', 'completed', 'cancelled', 'failed', 'timeout'])
const safeCode = (code: unknown) => typeof code === 'string' && /^\d{15}$/.test(code) ? code : undefined
export function startupSummary(text: string): Omit<ConnectionReport, 'reachable'> {
  const events = new Map<string, HealthStep>()
  let lastAt = 0
  let state: ConnectionReport['state'] = 'unknown'
  let code: string | undefined
  for (const line of text.split('\n')) {
    let event
    try { event = JSON.parse(line) } catch { continue }
    if (event?.schema !== 'alpha.diagnostic.v1') continue
    const { operation, outcome, at } = event
    if ((operation === 'startup_attempt' && outcome === 'started') ||
        (operation === 'startup_runtime_verify' && (outcome === 'started' || outcome === 'completed'))) {
      events.clear()
      state = 'starting'
      code = undefined
    }
    const label = stages.get(operation)
    const { durationMs } = event
    if (label && valid.has(outcome)) events.set(operation, {
      operation, label, outcome, code: safeCode(event.code),
      durationMs: typeof durationMs === 'number' && durationMs >= 0 && durationMs <= 600000 ? durationMs : undefined
    })
    if (operation === 'runtime_state') {
      const observed = event.state?.backend?.state
      if (observed === 'ready' || observed === 'starting' || observed === 'unavailable') state = observed
    } else if (operation === 'startup_attempt') {
      if (outcome === 'completed') state = 'ready'
      if (['failed', 'timeout', 'cancelled'].includes(outcome)) {
        state = 'unavailable'
        code = safeCode(event.code)
      }
    } else if (operation === 'interface_failure' && event.module === 'desktop' && state !== 'ready') {
      code ||= safeCode(event.code)
    } else if (!label) continue
    if ((operation !== 'runtime_state' || !lastAt) && typeof at === 'string' && Number.isFinite(Date.parse(at))) lastAt = Date.parse(at)
  }
  return { state, lastAt, code, steps: [...stages.keys()].flatMap(key => events.has(key) ? [events.get(key)!] : []) }
}

export async function readStartup(folder: string): Promise<Omit<ConnectionReport, 'reachable'>> {
  const path = join(folder, 'logs', 'weflow-lite-diagnostics.jsonl')
  const stat = await lstat(path)
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error('没有可用的启动诊断。')
  const file = await open(path, 'r')
  try {
    const length = Math.min(stat.size, 512 * 1024)
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await file.read(buffer, 0, length, stat.size - length)
    return startupSummary(buffer.toString('utf8', 0, bytesRead))
  } finally { await file.close() }
}

export async function connectionReport(folder: string, port: number): Promise<ConnectionReport> {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('请检查本机端口。')
  // Single, user-chosen loopback endpoint. Send no authentication or application data.
  const reachable = await new Promise<boolean>(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port })
    const finish = (ok: boolean) => { socket.destroy(); resolve(ok) }
    socket.setTimeout(1100)
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.once('timeout', () => finish(false))
  })
  const summary = await readStartup(folder).catch(() => startupSummary(''))
  return { ...summary, reachable }
}

/** Confirm the public 1.2.1 challenge before requesting any credential. No chat is requested here. */
export async function inspectEndpoint(port: number): Promise<ConnectionReport['endpoint']> {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('请检查本机端口。')
  try {
    const response = await fetch('http://127.0.0.1:' + port + '/v1/capabilities', {
      method: 'GET', redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(1800)
    })
    const isWeFlow = response.status === 401 &&
      response.headers.get('www-authenticate') === 'Bearer realm="WeFlow-Lite integrations"'
    await response.body?.cancel().catch(() => undefined)
    return isWeFlow ? 'weflow' : 'other'
  } catch { return 'closed' }
}

// This report is generated exclusively from the main process' allow-listed projection.
export function diagnosticText(report: ConnectionReport) {
  const lines = [
    'WeFlow-Lite 启动诊断摘要',
    '生成时间　' + new Date().toISOString(),
    '系统版本　' + [process.platform, report.environment?.windowsBuild || release(), process.arch].join(' '),
    ...(report.environment ? [
      '微信版本　' + (report.environment.clientVersion || '未识别') + (report.environment.clientRunning ? '（运行中）' : '（未运行）'),
      '微信主模块版本　' + (report.environment.coreVersion || '未识别'),
      'WeFlow 运行版本　' + (report.environment.engineVersions.join('、') || '未运行')
    ] : []),
    ...(report.files ? ['参照 1.2.1 压缩包　' + report.files.checked + '/' + report.files.total + ' 个文件一致'] : []),
    '本机端口　' + (report.endpoint === 'weflow' ? 'WeFlow 集成服务已响应' :
      report.reachable ? '有响应（未识别为 WeFlow）' : '无响应'),
    '最近记录　' + (report.lastAt ? new Date(report.lastAt).toISOString() : '未找到可识别的记录'),
    '服务状态　' + report.state,
    '启动诊断号　' + (report.code || '无'),
    '',
    ...report.steps.map(step => [step.operation, step.label, step.outcome, step.code,
      step.durationMs != null ? step.durationMs + ' ms' : ''].filter(Boolean).join('　')),
    '',
    '仅含本机启动状态，不含账号、凭据、聊天内容、文件路径或原始日志。'
  ]
  return lines.join('\r\n') + '\r\n'
}
