import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { ArrowUpRight, Check, Eye, EyeOff, KeyRound, LoaderCircle, Plug, X } from 'lucide-react'
import { DEFAULT_PORT, type ConnectionReport, type Info, type JobProgress, type Scope, type StudioBridge } from '../../../../../shared/studio'
import { ConnectionStatus } from './ConnectionStatus'

declare global { interface Window { studio: StudioBridge } }
export const api = window.studio

export function Modal({ title, children, close, busy = false, large = false }: {
  title: string; children: ReactNode; close: () => void; busy?: boolean; large?: boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  useEffect(() => {
    const node = dialog.current!
    const trigger = document.activeElement
    node.showModal()
    return () => {
      node.close()
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true })
    }
  }, [])
  return <dialog ref={dialog} className={large ? 'wide' : ''} aria-labelledby={titleId}
    onCancel={e => { e.preventDefault(); if (!busy) close() }}>
    <div className="dialog-header">
      <h2 id={titleId}>{title}</h2>
      <button className="key round" aria-label="关闭" disabled={busy} onClick={close}><X size={18}/></button>
    </div>
    {children}
  </dialog>
}

export function CheckDot({ checked, partial }: { checked: boolean; partial?: boolean }) {
  return <span aria-hidden="true" className={'tick' + (checked ? ' on' : '') + (partial ? ' some' : '')}>
    {checked && <Check size={14} strokeWidth={3.5}/>}
  </span>
}

export function Connect({ info, connect, close, initialPort }: {
  info: Info; connect: (key: string, port: number) => Promise<void>; close: () => void; initialPort?: number
}) {
  const [reveal, setReveal] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const credential = useRef<HTMLInputElement>(null)
  const port = useRef<HTMLInputElement>(null)
  const [report, setReport] = useState<ConnectionReport>()
  const [checking, setChecking] = useState(false)
  const [started, setStarted] = useState(0)
  const [canLaunch, setCanLaunch] = useState(info.canLaunch)
  const checkingRef = useRef(false)
  const ready = report?.endpoint === 'weflow'
  const running = Boolean(report?.environment?.engineVersions.length)
  const incomplete = Boolean(report?.files && report.files.total !== report.files.checked)
  const showRepair = info.platform === 'win32' && !ready && incomplete
  const blocked = waiting || checking
  async function check(quick = false) {
    if (!port.current || checkingRef.current) return
    const value = port.current.valueAsNumber
    checkingRef.current = true
    setError('')
    setChecking(true)
    try {
      const response = await api.diagnose(value, quick)
      if (value !== port.current?.valueAsNumber) return
      setReport(response)
      if (started) {
        if (response.endpoint === 'weflow' || (response.lastAt >= started - 750 &&
            ['ready', 'unavailable'].includes(response.state))) {
          setStarted(0)
          if (quick) setReport(await api.diagnose(value))
        } else if (Date.now() - started >= 130000) {
          setNotice('等待已超过两分钟。请在 WeFlow 查看启动提示或重新检测。')
          setStarted(0)
        }
      }
    } catch (e) { setError(e instanceof Error ? e.message : '请检查端口。'); setStarted(0) }
    finally { setChecking(false); checkingRef.current = false }
  }
  useEffect(() => { void check() }, [])
  useEffect(() => {
    if (!started) return
    const id = window.setInterval(() => void check(true), 1700)
    return () => window.clearInterval(id)
  }, [started])
  async function launch() {
    if (blocked || started) return
    setError('')
    setNotice('')
    setWaiting(true)
    const at = Date.now()
    try {
      await api.openWeFlow()
      if (canLaunch) setStarted(at)
    } catch (e) { setError(e instanceof Error ? e.message : '未能启动 WeFlow。') }
    finally { setWaiting(false) }
  }
  async function repair() {
    if (blocked) return
    setWaiting(true); setNotice(''); setError('')
    try {
      const answer = await api.restorePackage()
      if (answer) {
        setNotice(answer.restored ? '已恢复原版文件。' + (answer.backedUp ? '旧目录已另存为备份。' : '') : '文件已完整，无需恢复。')
        setCanLaunch((await api.info()).canLaunch)
        await check()
      }
    } catch (e) { setError(e instanceof Error ? e.message : '恢复原包失败。') }
    finally { setWaiting(false) }
  }
  async function submit() {
    if (blocked || !ready || !credential.current || !port.current) return
    setError(''); setWaiting(true)
    try {
      await connect(credential.current.value.trim(), port.current.valueAsNumber)
      if (credential.current) credential.current.value = ''
      close()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '连接失败，请重试。')
      setWaiting(false)
    }
  }
  return <Modal title="读取本机微信" large busy={waiting} close={close}>
    <form className="direct-flow" onSubmit={e => { e.preventDefault(); if (ready) void submit(); else void check() }}>
      <div className="port-line">
        <label htmlFor="port">本机服务端口</label>
        <div className="inset input">
          <input id="port" ref={port} type="number" min={1024} max={65535} defaultValue={initialPort || DEFAULT_PORT}
            disabled={waiting || !!started} required onChange={() => { setReport(undefined); setError(''); setNotice('') }}/>
        </div>
        <button type="button" className="key compact" disabled={blocked} onClick={() => void check()}>
          {checking && <LoaderCircle className="spin" size={14}/>}{checking ? '正在检测' : '检测连接'}
        </button>
      </div>
      {report ? <ConnectionStatus report={report} starting={!!started && !ready}/> :
        <p className="fineprint">{checking ? '正在核对本机版本、启动状态和服务端口…' : '请确认端口后点「检测连接」。'}</p>}
      {ready && <>
        <div className="grant-help">
          <p>在 WeFlow「数据集成中心」授权要导出的会话，并允许「会话列表」和「后台聊天导出」。</p>
          <label htmlFor="credential">应用凭据</label>
          <div className="inset input"><KeyRound size={17}/>
            <input id="credential" ref={credential} type={reveal ? 'text' : 'password'} placeholder="仅用于本次连接"
              maxLength={2048} spellCheck={false} autoComplete="off" required disabled={waiting}/>
            <button className="minor" type="button" onClick={() => setReveal(!reveal)} aria-label={reveal ? '隐藏凭据' : '显示凭据'}>
              {reveal ? <EyeOff size={17}/> : <Eye size={17}/>}
            </button>
          </div>
        </div>
      </>}
      {showRepair && <p className="fineprint">恢复仅使用原版 1.2.1 ZIP，保留旧目录。请先正常退出 WeFlow。</p>}
      {notice && <p className="fineprint" role="status">{notice}</p>}
      {error && <p role="alert" className="error-message">{error}</p>}
      <div className="dialog-actions">
        <button className="key plain" type="button" onClick={close} disabled={waiting}>关闭窗口</button>
        {ready ? <button className="key primary" disabled={blocked} type="submit">
          {waiting ? <><LoaderCircle size={18} className="spin"/>正在连接</> : <><Plug size={18}/>加载会话</>}
        </button> : showRepair ? <button className="key primary" type="button" disabled={blocked || running}
          onClick={() => void repair()}>从原包恢复</button> :
        started ? <button className="key plain" type="button" onClick={() => setStarted(0)}>停止等待</button> :
        running ? <button className="key primary" type="button" disabled={blocked} onClick={() => void check()}>刷新启动状态</button> :
        <button className="key primary" type="button" disabled={blocked || !report} onClick={() => void launch()}>
          <ArrowUpRight size={17}/>{canLaunch ? info.platform === 'win32' ? '打开 1.2.1 便携版' : '打开 WeFlow' : '前往 WeFlow 发布页'}
        </button>}
      </div>
    </form>
  </Modal>
}

export type Extras = Pick<Scope, 'transcribe' | 'insights' | 'ocr' | 'articles'>

function Switch({ title, note, checked, disabled, onChange }: {
  title: string; note: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void
}) {
  return <label className="split extra-option">
    <span>{title}<small>{note}</small></span>
    <input type="checkbox" role="switch" aria-label={title} disabled={disabled} checked={checked}
      onChange={e => onChange(e.target.checked)} />
  </label>
}
export function Advanced({ scope, supportsOcr, close, apply }: {
  scope: Scope; supportsOcr: boolean; close: () => void; apply: (extras: Extras) => void
}) {
  const [notes, setNotes] = useState(scope.insights)
  const [voice, setVoice] = useState(scope.transcribe)
  const [ocr, setOcr] = useState(scope.ocr)
  const [articles, setArticles] = useState(scope.articles)
  const web = scope.format === 'html'
  const audio = scope.media.includes('voice')
  const image = scope.media.includes('image')
  const localVoice = scope.source === 'local' || web || scope.format === 'csv'
  return <Modal title="高级设置" close={close}>
    <Switch title="语音转文字" disabled={!audio} checked={audio && voice} onChange={setVoice}
      note={!audio ? '请先在媒体附件中勾选语音。' : localVoice ? '本机识别普通话。首次使用需联网下载语音模型。' : '由 WeFlow 提供可用的语音转写。'}/>
    <Switch title="生成信息清单" disabled={!web} checked={web && notes} onChange={setNotes}
      note={web ? '按招聘、需求、简历等类别整理线索，并保留原消息供核对。' : '选择 HTML 可搜索网页后可启用。'}/>
    <Switch title="识别图片文字" disabled={!web || !notes || !image || !supportsOcr} checked={ocr && web && image && notes && supportsOcr}
      onChange={setOcr} note={!supportsOcr ? '当前平台暂未接入系统 OCR。' : !web || !notes || !image ?
        '需要同时选择 HTML、图片和信息清单。' : '调用 Windows OCR，把海报文字用于分类。'}/>
    <Switch title="读取公众号文章" disabled={!web || !notes} checked={web && notes && articles} onChange={setArticles}
      note={web && notes ? '联网访问消息中的微信公众号链接，仅将正文用于信息清单。' : '开启 HTML 信息清单后可使用。'}/>
    <div className="dialog-actions">
      <button className="key plain" onClick={close}>取消</button>
      <button className="key primary" onClick={() => {
        apply({ insights: web && notes, ocr: web && notes && image && supportsOcr && ocr,
          articles: web && notes && articles, transcribe: audio && voice })
        close()
      }}>应用设置</button>
    </div>
  </Modal>
}

export function progressLabel(p: JobProgress) {
  const amount = p.total ? ` ${p.current?.toLocaleString() || 0} / ${p.total.toLocaleString()}` : ''
  return ({
    request: '正在提交导出', queue: '等待 WeFlow 处理',
    export: `已导出 ${(p.count || 0).toLocaleString()} 条消息 · ${(p.media || 0).toLocaleString()} 个附件`,
    download: '正在保存文件' + amount, messages: '正在整理消息' + amount, writing: '正在写入聊天记录',
    voice: '正在转写语音，首次运行需下载模型', insights: '正在生成信息清单' + amount, finish: '正在保存归档'
  })[p.phase]
}
