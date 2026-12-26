import { useState } from 'react'
import type { ConnectionReport } from '../../../../../shared/studio'
import { AlertCircle, CheckCircle2, Clock3 } from 'lucide-react'

const label = { completed: '通过', started: '进行中', cancelled: '已中止', failed: '失败', timeout: '超时' }

export function ConnectionStatus({ report, starting }: { report: ConnectionReport; starting: boolean }) {
  const [saved, setSaved] = useState('')
  const failed = report.steps.find(s => s.outcome === 'failed' || s.outcome === 'timeout')
  const recognized = report.endpoint === 'weflow'
  const program = report.environment
  const files = report.files
  const pending = !recognized && (starting || (report.state === 'starting' && Boolean(program?.engineVersions.length)))
  const active = Boolean(program?.engineVersions.length)
  const blocked = !pending && report.state === 'unavailable' && Boolean(failed)
  const title = recognized ? 'WeFlow 集成服务已响应' : report.reachable ? '端口与 WeFlow 不匹配' :
    pending ? '正在等待数据服务' : blocked ? (active ? '数据服务未能启动' : '上次启动失败') :
    active && report.state === 'ready' ? '等待开启数据集成服务' : '尚未连接数据服务'
  const note = recognized ? '输入授权信息后可以选择会话，微信密码无需提供。' :
    report.reachable ? '请核对数据集成中心显示的端口，当前不会发送凭据。' :
    pending ? '正在检测启动进度。你可以先在 WeFlow 确认账号和本机服务。' :
    blocked && failed ? (failed.label + (failed.outcome === 'timeout' ? '超时。' : '失败。') +
      (failed.operation === 'startup_data_host_parent' ? '引擎未就绪，还不能读取微信会话。' : '请查看 WeFlow 的启动提示。')) :
    active ? '请在 WeFlow 完成账号选择，在「数据集成中心」开启本机服务。' :
      '请先打开 WeFlow-Lite，在「数据集成中心」开启本机服务。'
  return <section className="connection-status" aria-label="连接诊断" role="status">
    <div className="split">
      <b>{recognized ? <CheckCircle2 size={17}/> : pending ? <Clock3 size={17}/> : <AlertCircle size={17}/>}{title}</b>
      {!recognized && !pending && failed?.code && <code>{failed.code}</code>}
    </div>
    <p>{note}</p>
    {program && <div className="env">
      {program.windowsBuild && <div className="split"><span>Windows 内部版本</span><span>{program.windowsBuild}</span></div>}
      <div className="split"><span>本机微信</span><span>{program.clientVersion || '未识别版本'} · {program.clientRunning ? '运行中' : '未检测到运行'}</span></div>
      {program.coreVersion && program.coreVersion !== program.clientVersion &&
        <div className="split health-failed"><span>微信主模块版本不同</span><span>{program.coreVersion}</span></div>}
      <div className="split"><span>WeFlow 进程</span><span>{program.engineVersions.join('、') || (starting ? '启动中' : '未启动')}</span></div>
      {files && <div className={'split ' + (files.total === files.checked ? 'health-completed' : 'health-failed')}>
        <span>1.2.1 便携版</span><span>{files.checked} / {files.total} 个文件与原包一致</span>
      </div>}
    </div>}
    {report.steps.length > 0 && <details>
      <summary>最近的启动记录 {report.lastAt ? new Date(report.lastAt).toLocaleString('zh-CN', { hour12: false }) : ''}</summary>
      {report.steps.map(step => <div key={step.operation} className={'split health-' + step.outcome}>
        <span>{step.label}</span><span>{step.durationMs != null ? Math.round(step.durationMs) + ' ms　' : ''}{step.code} {label[step.outcome]}</span>
      </div>)}
      {report.code && <div className="split"><span>启动诊断号</span><span>{report.code}</span></div>}
    </details>}
    <div className="split diagnostic-actions">
      <span>{saved || '不会保存账号、凭据或聊天。'}</span>
      <button type="button" className="minor" onClick={async () => {
        try { setSaved(await window.studio.saveDiagnostics() ? '诊断摘要已保存' : '') }
        catch (e) { setSaved(e instanceof Error ? e.message : '未能保存，请重试。') }
      }}>保存诊断摘要</button>
    </div>
  </section>
}
