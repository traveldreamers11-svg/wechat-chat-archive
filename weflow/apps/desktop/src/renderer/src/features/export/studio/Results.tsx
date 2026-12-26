import { useState } from 'react'
import { ArrowUpRight, CircleAlert, CircleCheck, Clock3, Download, FileText, FolderOpen, LoaderCircle, ShieldCheck, Square, X } from 'lucide-react'
import type { Info, Receipt, JobProgress, Scope } from '../../../../../shared/studio'
import { api, Modal, progressLabel } from './controls'
import { formatName } from './Settings'

const amount = (n: number) => n.toLocaleString('zh-CN')
const counts = (item: Receipt) => [
  amount(item.count) + ' 条消息',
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
    {notes && <div className="warnings">
      {item.issues > 0 && <p>{item.issues} 项内容需要核对，请查看导出文件夹或 WeFlow 的任务记录。</p>}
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
  const [error, setError] = useState('')
  const cmd = info.platform === 'darwin' ? '⌘' : 'Ctrl'
  return <Modal title="导出指南" large close={close}>
    <div className="guide">
      <h3>直接读取本机微信</h3>
      <p>在微信登录后点「读取微信会话」。助手会检查本机的 WeFlow-Lite 服务。Windows 版可直接打开 1.2.1 便携版，出现启动故障时可保存诊断摘要。</p>
      <ol>
        <li>开启本地服务，添加应用并选择允许访问的会话。</li>
        <li>开启「会话列表」和「后台聊天导出」，获取应用凭据。</li>
        <li>在助手里核对端口，输入应用凭据。加载完成后，勾选会话和「图片」，点「开始导出」。</li>
      </ol>
      <button className="minor" onClick={() => void api.openWeFlow().catch(e => setError(e.message))}>
        {info.canLaunch ? '打开 WeFlow' : '前往 WeFlow 发布页'}<ArrowUpRight size={15}/>
      </button>
      <h3>从已有文件导出</h3>
      <p>支持 ChatLab JSON、JSONL、UTF-8 文本和本助手导出的消息 JSON。请保留原目录中的附件和媒体清单。把聊天文件拖进窗口，或按 {cmd} + O 选择文件。点击会话旁的信息按钮可更换附件清单。</p>
      <h3>筛选与归档</h3>
      <p>按住 Shift 连选多个会话。「全选」只选中当前筛选结果。按 {cmd} + Enter 开始导出。每次导出都会新建文件夹，请一起保存网页和附件。</p>
      <p>可搜索网页支持在「高级设置」中生成信息清单。语音模型首次下载和读取公众号文章需要联网。请仅处理你有权使用的记录。</p>
      {error && <p className="error-message" role="alert">{error}</p>}
      <div className="split credits">
        <span>聊天导出助手 {info.version}</span>
        <button className="minor" onClick={() => void api.help().catch(e => setError(e.message))}>基于 WeFlow-Lite · CC BY-NC-SA 4.0 <ArrowUpRight size={14}/></button>
      </div>
    </div>
  </Modal>
}

type FooterProps = {
  scope: Scope; ready: boolean; start: () => void; progress: JobProgress | null; cancel: () => void
  cancelling: boolean; result: Receipt | null; dismiss: () => void; showHistory: () => void
  openFolder: () => void; loading: boolean; shortcut: string
}

export function Footer(props: FooterProps) {
  const { scope, ready, start, progress, cancel, cancelling, result, dismiss, showHistory, openFolder, loading, shortcut } = props
  const needsReview = result && (result.partial || result.issues > 0)
  return <footer className="bottom-bar">
    {progress ? <>
      <div className="running" role="status">
        <b>{cancelling ? '正在取消导出' : progressLabel(progress)}</b>
        {progress.detail && <span>{progress.detail}</span>}
        <progress aria-label="导出进度" value={progress.fraction} max={1}/>
      </div>
      <button className="key plain" disabled={cancelling} onClick={cancel}><Square size={16}/>取消导出</button>
    </> : result ? <>
      <div className={'done' + (needsReview ? ' attention' : '')} role="status">
        {needsReview ? <CircleAlert/> : <CircleCheck/>}
        <span><b>{result.partial ? '部分完成' : result.issues ? '已导出，有内容需核对' : '导出完成'}</b>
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
        <ShieldCheck size={18}/>{scope.articles ? '已开启联网读取文章' : scope.transcribe ? '已开启语音转写' : '聊天记录在本机处理'}
      </div>
      <div className="summary" aria-live="polite">
        <span>已选 <strong>{amount(scope.ids.length)}</strong> 个会话</span>
        <span>{formatName(scope.format)}</span>
        <span>{scope.media.length ? scope.media.length + ' 类附件' : '不含附件'}</span>
      </div>
      <button className="key primary export" disabled={!ready || loading} onClick={start} title={ready ? shortcut : '请先选择会话'}>
        {loading ? <LoaderCircle className="spin" size={20}/> : <Download size={21} strokeWidth={2.4}/>}
        {loading ? '正在读取' : '开始导出'}
      </button>
    </>}
  </footer>
}
