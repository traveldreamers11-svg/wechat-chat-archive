import { useState } from 'react'
import { CalendarDays, ChevronDown, FolderOpen, Layers, LockKeyhole, SlidersHorizontal } from 'lucide-react'
import { MORE_FORMATS, LOCAL_FORMATS, type Format, type Info, type Scope } from '../../../../../shared/studio'
import {
  EXPORT_RANGE_PRESETS, EXPORT_MEDIA_KIND_LABELS, EXPORT_MEDIA_KIND_ORDER, exportRangePresetStart, type ExportRangePreset
} from '../export-center-model'
import { FormatArt, MediaArt } from './Art'
import { Advanced, CheckDot, Modal } from './controls'

export type Range = { preset: ExportRangePreset; start: string; end: string }
const mainFormats = [
  { id: 'html', title: 'HTML', detail: '可搜索网页' },
  { id: 'xlsx', title: 'Excel', detail: '电子表格' },
  { id: 'txt', title: 'TXT', detail: '纯文本' },
  { id: 'json', title: 'JSON', detail: '结构化数据' }
] as const
export const formatName = (id: Format) => mainFormats.find(f => f.id === id)?.title ||
  MORE_FORMATS.find(f => f.id === id)?.name || id

export function isOffered(source: Scope['source'], format: Format, info: Info) {
  return (source === 'local' || source === 'native') && LOCAL_FORMATS.includes(format)
}

export function rangeLimits(range: Range) {
  const { preset, start, end } = range
  const from = preset === 'custom' ? start && start + 'T00:00:00' : exportRangePresetStart(preset, new Date())
  return {
    startTimeUnixMs: from ? Date.parse(from) : undefined,
    endTimeUnixMs: preset === 'custom' && end ? Date.parse(end + 'T23:59:59.999') : undefined
  }
}

function Dates({ range, apply, close }: { range: Range; apply: (r: Range) => void; close: () => void }) {
  const [start, setStart] = useState(range.start)
  const [end, setEnd] = useState(range.end)
  const reversed = Boolean(start && end && start > end)
  return <Modal title="自定义时间" close={close}>
    <form onSubmit={event => {
      event.preventDefault()
      if (!reversed && (start || end)) { apply({ preset: 'custom', start, end }); close() }
    }}>
      <div className="date-fields">
        <label>开始日期<input className="inset" type="date" min="1970-01-02" max="9999-12-31"
          value={start} onChange={e => setStart(e.target.value)}/></label>
        <label>结束日期<input className="inset" type="date" min="1970-01-02" max="9999-12-31"
          value={end} onChange={e => setEnd(e.target.value)}/></label>
      </div>
      {reversed ? <p role="alert" className="error-message">结束日期不能早于开始日期。</p> :
        <p className="fineprint">按本机时区计算，包含起止当天。留空一端表示不限。</p>}
      <div className="dialog-actions">
        <button type="button" className="key plain" onClick={close}>取消</button>
        <button className="key primary" disabled={reversed || (!start && !end)}>应用时间</button>
      </div>
    </form>
  </Modal>
}

type Props = {
  textOnly: boolean; noDate: boolean; scope: Scope; info: Info; range: Range; setRange: (range: Range) => void
  change: (diff: Partial<Scope>) => void; chooseDirectory: () => void
}

export function Settings({ textOnly, noDate, scope, info, range, setRange, change, chooseDirectory }: Props) {
  const [modal, setModal] = useState<'advanced' | 'more' | 'dates' | null>(null)
  const close = () => setModal(null)
  const supported = (id: Format) => isOffered(scope.source, id, info)
  const toggleFormat = (id: Format) => {
    change({ format: id, ...(id === 'html' ? {} : { insights: false, ocr: false, articles: false }) })
    close()
  }
  const media = scope.media
  const all = media.length === EXPORT_MEDIA_KIND_ORDER.length
  const setMedia = (next: Scope['media']) => change({
    media: next, transcribe: scope.transcribe && next.includes('voice'), ocr: scope.ocr && next.includes('image')
  })
  const more = MORE_FORMATS.filter(item => supported(item.id))
  const incremental = scope.source === 'native' && scope.incremental !== false
  const extra = more.find(item => item.id === scope.format)
  const formats = extra ? [...mainFormats.slice(0, 3), {
    id: extra.id, title: extra.id === 'csv' ? 'CSV' : 'MD', detail: extra.name
  }] : mainFormats
  const extrasCount = [scope.insights, scope.transcribe, scope.ocr, scope.articles].filter(Boolean).length
  const custom = range.preset === 'custom'
  const label = (range.start || '不限') + ' 至 ' + (range.end || '不限')
  return <section className="panel settings" aria-label="导出设置">
    <div className="split panel-title">
      <h2>导出设置</h2>
      <button className="key compact" onClick={() => setModal('advanced')}>
        <SlidersHorizontal size={16}/>高级设置{extrasCount > 0 && <span className="badge">{extrasCount}</span>}
      </button>
    </div>
    <div className="settings-body">
      {scope.source === 'native' && <div className="setting incremental">
        <span className="mode-icon"><Layers size={21}/></span>
        <div className="mode-copy">
          <h3>写入方式</h3>
          <p>{incremental ? '在同一份归档中更新新增和修改的消息。' : '每次新建文件夹，单独保存本次导出。'}</p>
        </div>
        <div className="segments modes" role="group" aria-label="写入方式">
          <button aria-pressed={incremental} onClick={() => change({ incremental: true })}>增量同步</button>
          <button aria-pressed={!incremental} onClick={() => change({ incremental: false })}>独立快照</button>
        </div>
      </div>}
      <div className="setting range">
        <div className="split section-title">
          <h3>时间范围</h3>
          {incremental && <span className="source-note"><LockKeyhole size={13}/>增量同步包含全部历史消息</span>}
          {noDate && range.preset !== 'all' && !custom && <span className="source-note">无时间的消息将被跳过</span>}
          {!incremental && custom && <button className="minor" onClick={() => setModal('dates')}>{label}</button>}
        </div>
        <div className="segments presets" role="group" aria-label="时间范围">
          {EXPORT_RANGE_PRESETS.map(item =>
            <button key={item.id} disabled={incremental} aria-pressed={item.id === (incremental ? 'all' : range.preset)} onClick={() => {
              if (item.id === 'custom') setModal('dates')
              else setRange({ ...range, preset: item.id })
            }}>{item.id === 'custom' && <CalendarDays size={16}/>}{item.label}</button>)}
        </div>
      </div>
      <div className="setting">
        <div className="split section-title">
          <h3>导出格式</h3>
          {(more.length > 0 || extra) && <button className="minor" aria-haspopup="dialog" onClick={() => setModal('more')}>
            更多格式<ChevronDown size={15}/>
          </button>}
        </div>
        <div className="format-grid" role="group" aria-label="导出格式">
          {formats.map(f => <button key={f.id} className="key option format" disabled={!supported(f.id)}
            aria-pressed={scope.format === f.id} onClick={() => toggleFormat(f.id)} title={supported(f.id) ? formatName(f.id) : '当前连接不支持此格式'}>
            <FormatArt format={f.id}/>
            <span className="option-label"><strong>{f.title}</strong><small>{f.detail}</small></span>
            <CheckDot checked={scope.format === f.id}/>
          </button>)}
        </div>
      </div>
      <div className="setting">
        <div className="split section-title">
          <h3>媒体附件</h3>
          {textOnly ? <span className="source-note"><LockKeyhole size={13}/>{incremental ? '增量同步仅保留附件占位' : '纯文字会话不含附件'}</span> : <button className="minor" onClick={() => setMedia(all ? [] : [...EXPORT_MEDIA_KIND_ORDER])}>{all ? '清空附件' : '全选附件'}</button>}
        </div>
        <div className="media-grid" role="group" aria-label="媒体附件">
          {EXPORT_MEDIA_KIND_ORDER.map(kind => {
            const checked = media.includes(kind)
            return <button key={kind} disabled={textOnly} className="key option media" aria-pressed={checked}
              onClick={() => setMedia(checked ? media.filter(m => m !== kind) : [...media, kind])}>
              <MediaArt kind={kind}/><span>{EXPORT_MEDIA_KIND_LABELS[kind]}</span>
              <CheckDot checked={checked}/>
            </button>
          })}
        </div>
      </div>
      <div className="setting destination">
        <div className="split section-title"><h3>保存位置</h3></div>
        <button className="inset path" title={info.destination} onClick={chooseDirectory} aria-label={'更改保存位置 ' + info.destination}>
          <FolderOpen size={21} strokeWidth={2.1}/>
          <bdi dir="ltr">{info.destination}</bdi>
          <span className="key compact">更改</span>
        </button>
      </div>
    </div>
    {modal === 'advanced' && <Advanced scope={scope} supportsOcr={info.ocr} close={close} apply={change}/>}
    {modal === 'dates' && <Dates range={range} close={close} apply={setRange}/>}
    {modal === 'more' && <Modal title="更多导出格式" close={close}>
      <div className="other-formats">
        {[...(extra && supported('json') ? [{ id: 'json' as const, name: 'JSON 结构化数据' }] : []), ...more].map(item =>
          <button key={item.id} className="key option" aria-pressed={item.id === scope.format}
            onClick={() => toggleFormat(item.id)}>{item.name}<CheckDot checked={item.id === scope.format}/></button>)}
      </div>
      <p className="fineprint">{scope.source === 'local' || scope.source === 'native' ? '本机处理支持 HTML、Excel、TXT、JSON、CSV 和 Markdown。' :
        '可选格式根据连接的 WeFlow 版本调整。信息清单仅适用于可搜索网页。'}</p>
    </Modal>}
  </section>
}
