import { useState } from 'react'
import { CircleAlert, CircleCheck, Clock3, Download, FileText, FolderOpen, LoaderCircle, ShieldCheck, Square, X } from 'lucide-react'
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
      <h3>独立直读本机微信</h3>
      <p>保持电脑微信登录，在「本机微信」点「读取微信会话」。助手只读提取当前微信进程中的数据库密钥，直接解密本机数据库及 WAL 日志；不需要启动其他服务或输入应用凭据。读取后的会话列表、头像和最近消息预览用 Windows DPAPI 加密保存；每次成功读取还会把该账号的数据库密钥单独用 DPAPI 加密保存在本机，用于微信未登录时的离线导出。重新打开助手直接显示缓存，只有手动点「重新读取本机微信」才会刷新当前登录账号。点击会话即可预览最近 30 条消息。</p>
      <ol>
        <li>登录电脑微信，确认会话列表已经加载。</li>
        <li>默认开启「增量同步」：选择会话后，助手把新消息写入固定目录的 SQLite 仓库，并持续重写同一个 HTML/Excel/JSON 文件。重复同步不会重复消息，也不会新建时间目录。多个微信账号按账号标签分开显示、分别导出，每次只处理当前已解锁账号。</li>
        <li>如需独立快照，关闭「增量同步」再导出；图片、语音等媒体附件目前需在完全导出模式下按密钥可用性处理。</li>
      </ol>
      <p>每个账号的增量仓库位于保存位置下的「微信增量归档\账号标识」目录，内含 <b>wechat_archive.sqlite3</b> 与当前格式的输出文件。其他本机工具可分别只读查询；同步日志记录在 sync_runs 表。缓存中的其他账号可预览，切换登录并重新读取后才能导出该账号。</p>
      <p>账号成功读取一次并保存离线密钥后，标签显示「离线可用」。之后即使退出或切换微信登录，仍可直接选择该账号增量导出文字和结构化记录；若数据库重建导致密钥失效，需要重新登录读取一次。离线密钥缓存保护你的聊天记录访问权，请保持 Windows 账户锁屏和磁盘加密。</p>
      <h3>从已有文件导出</h3>
      <p>支持 ChatLab JSON、JSONL、UTF-8 文本和本助手导出的消息 JSON。请保留原目录中的附件和媒体清单。把聊天文件拖进窗口，或按 {cmd} + O 选择文件。点击会话旁的信息按钮可更换附件清单。</p>
      <h3>筛选与归档</h3>
      <p>按住 Shift 连选多个会话。「全选」只选中当前筛选结果。按 {cmd} + Enter 开始导出。每次导出都会新建文件夹，请一起保存网页和附件。</p>
      <p>可搜索网页支持在「高级设置」中生成信息清单。语音模型首次下载和读取公众号文章需要联网。请仅处理你有权使用的记录。</p>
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
