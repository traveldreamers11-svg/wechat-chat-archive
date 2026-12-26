import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Check, X } from 'lucide-react'
import type { JobProgress, Scope, StudioBridge } from '../../../../../shared/studio'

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
  return <Modal title="高级设置" close={close}>
    <Switch title="语音转文字" disabled={!audio} checked={audio && voice} onChange={setVoice}
      note={!audio ? '请先在媒体附件中勾选语音。完全导出模式支持本机转写。' : '本机识别普通话。首次使用需联网下载语音模型。'}/>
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
    request: '正在提交处理', queue: '等待处理',
    export: `正在读取本机微信 ${(p.count || 0).toLocaleString()} 条消息`,
    download: '正在保存文件' + amount, messages: '正在整理消息' + amount, writing: '正在更新增量归档',
    voice: '正在转写语音，首次运行需下载模型', insights: '正在生成信息清单' + amount, finish: '正在保存归档'
  })[p.phase]
}
