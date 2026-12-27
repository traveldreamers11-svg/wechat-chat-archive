import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowRight, CircleAlert, CircleCheck, Clock3, Download, FileText, FolderOpen, LoaderCircle, ShieldCheck, Square, X } from 'lucide-react'
import type { Info, Receipt, JobProgress, Scope } from '../../../../../shared/studio'
import { api, Modal, progressLabel } from './controls'
import { formatName } from './Settings'

const amount = (n: number) => n.toLocaleString('zh-CN')
const counts = (item: Receipt) => [
  (item.incremental ? '累计 ' : '') + amount(item.count) + ' 条消息',
  ...(item.incremental ? ['本次新增 ' + amount(item.added || 0) + ' 条', '更新 ' + amount(item.updated || 0) + ' 条'] : []),
  ...(item.imageFiles === undefined ? [] : [amount(item.imageFiles) + ' 个图片文件']),
  '共 ' + amount(item.files) + ' 个文件'
].join(' · ')

function Result({ item }: { item: Receipt }) {
  const [error, setError] = useState('')
  const notes = item.warnings.length > 0 || item.issues > 0
  const reveal = (target: 'folder' | 'file') => {
    setError('')
    void api.reveal(item.id, target).catch(e => setError(e.message))
  }
  return <article className="result">
    <div className="split">
      <b>{formatName(item.format)} · {item.sessions} 个会话</b>
      <time>{new Date(item.time).toLocaleString('zh-CN', { hour12: false })}</time>
    </div>
    <p>{counts(item)}{item.partial && ' · 部分完成'}</p>
    <p className="inset result-path break">{item.folder}</p>
    {item.incremental && <p className="fineprint">持续维护同一目录：{item.archiveDb} 保存累计消息，{item.main} 每次同步后原位更新。</p>}
    {notes && <div className="warnings">
      {item.issues > 0 && <p>{item.issues} 项内容需要核对，请查看导出文件夹中的核对文件或提示。</p>}
      {item.warnings.map((note, i) => <p className="break" key={i}>{note}</p>)}
    </div>}
    {error && <p role="alert" className="error-message">{error}</p>}
    <div className="result-actions">
      {item.main && <button className="minor" onClick={() => reveal('file')}><FileText size={16}/>打开文件</button>}
      <button className="minor" onClick={() => reveal('folder')}><FolderOpen size={17}/>打开文件夹</button>
    </div>
  </article>
}

export function History({ records, close }: { records: Receipt[]; close: () => void }) {
  return <Modal title="导出记录" large close={close}>
    {records.length > 0 ? <>
      <p className="fineprint">这里保留本次运行的最近 50 条记录，退出后文件仍在保存位置。</p>
      {records.map(item => <Result key={item.id} item={item}/>)}
    </> : <div className="empty history-empty"><Clock3 size={38}/><h3>还没有导出记录</h3><p>本次运行中完成的导出会显示在这里。</p></div>}
  </Modal>
}

export function Help({ info, close }: { info: Info; close: () => void }) {
  const cmd = info.platform === 'darwin' ? '⌘' : 'Ctrl'
  return <Modal title="导出指南" large close={close}>
    <div className="guide">
      <h3>1. 选择会话</h3>
      <p>点击会话名称查看预览，勾选复选框加入导出名单。预览最多显示最近 30 条消息。已有文件未提供消息预览时，仅显示文件信息。</p>
      <p>按住 Shift 连选多个会话。「全选」只作用于当前筛选结果。点击「下一步」查看名单并设置导出选项。</p>
      <h3>2. 导出设置</h3>
      <p>核对名单、格式和保存位置。点击「上一步」可以继续选择。按 {cmd} + Enter 在第一步进入设置，在第二步开始导出。</p>
      <p>增量同步在同一目录更新全量历史记录，媒体仅保留占位。独立快照每次创建新文件夹，可选择时间和附件。请将网页与附件一起保存。</p>
      <h3>已有文件</h3>
      <p>拖入 ChatLab JSON、JSONL、UTF-8 文本，或按 {cmd} + O 选择文件。保留原目录中的附件和媒体清单。点击会话旁的信息按钮可更换清单。</p>
      <h3>隐私与存储</h3>
      <p>本机微信模式会读取并在本机加密缓存数据库密钥、会话列表、头像和预览。账号之间的缓存相互独立。仅预览缓存的账号无法导出。</p>
      <p>导出文件与增量归档数据库均为明文，请妥善保管。首次下载语音模型、读取公众号文章需要联网。请仅处理你有权使用的记录。</p>
      <div className="split credits">
        <span>聊天导出助手 {info.version}</span>
        <span>本机独立直读 · 归档组件基于 WeFlow-Lite（CC BY-NC-SA 4.0）</span>
      </div>
    </div>
  </Modal>
}

type FooterProps = {
  scope: Scope; ready: boolean; start: () => void; progress: JobProgress | null; cancel: () => void
  cancelling: boolean; result: Receipt | null; dismiss: () => void; showHistory: () => void
  openFolder: () => void; loading: string; shortcut: string
  configuring: boolean; next: () => void; back: () => void
}

function Waiting({ label }: { label: string }) {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const start = Date.now()
    const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - start) / 1000)), 1000)
    return () => window.clearInterval(timer)
  }, [])
  return <div className="waiting" role="status">
    <LoaderCircle className="spin" size={21}/><b>{label}</b>
    <span aria-live="off">已用时 {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}</span>
  </div>
}

export function Footer(props: FooterProps) {
  const { scope, ready, start, progress, cancel, cancelling, result, dismiss, showHistory, openFolder, loading, shortcut } = props
  const { configuring, next, back } = props
  const needsReview = result && (result.partial || result.issues > 0)
  return <footer className="bottom-bar">
    {progress ? <>
      <div className="running" role="status">
        <b>{cancelling ? '正在取消导出' : progressLabel(progress)}</b>
        {progress.detail && <span>{progress.detail}</span>}
        <progress aria-label="导出进度" value={progress.fraction} max={1}/>
      </div>
      <button className="key plain" disabled={cancelling} onClick={cancel}><Square size={16}/>取消导出</button>
    </> : loading ? <Waiting label={loading}/> : result ? <>
      <div className={'done' + (needsReview ? ' attention' : '')} role="status">
        {needsReview ? <CircleAlert/> : <CircleCheck/>}
        <span><b>{result.partial ? '部分完成' : result.issues ? '已导出，有内容需核对' : result.incremental ? '增量同步完成' : '导出完成'}</b>
          <small>{counts(result)}</small>
        </span>
      </div>
      <div className="result-actions">
        <button className="minor" onClick={showHistory}>查看详情</button>
        <button className="key primary" onClick={openFolder}><FolderOpen size={19}/>打开文件夹</button>
        <button className="key round" aria-label="继续导出" title="继续导出" onClick={dismiss}><X size={17}/></button>
      </div>
    </> : <>
      <div className="safety">
        <ShieldCheck size={17}/>{configuring && scope.articles ? '已开启联网读取文章' : configuring && scope.transcribe ? '已开启语音转写' : '聊天记录在本机处理'}
      </div>
      <div className="summary" aria-live="polite">
        <span>已选 <strong>{amount(scope.ids.length)}</strong> 个会话</span>
        {configuring && <>
          <span>{formatName(scope.format)}</span>
          <span>{scope.media.length ? scope.media.length + ' 类附件' : '不含附件'}</span>
        </>}
      </div>
      {configuring ? <>
        <button className="key plain back" onClick={back}><ArrowLeft size={17}/>上一步</button>
        {/* The previous step's button occupies this same spot. Ignore a trailing double-click. */}
        <button className="key primary export" disabled={!ready} onClick={event => {
          if (event.detail <= 1) start()
        }} title={shortcut}>
          <Download size={18} strokeWidth={2.3}/>开始导出
        </button>
      </> : <button className="key primary next" disabled={!scope.ids.length} onClick={next}
        title={scope.ids.length ? shortcut : '请先勾选要导出的会话'}>
        下一步<ArrowRight size={18} strokeWidth={2.3}/>
      </button>}
    </>}
  </footer>
}
