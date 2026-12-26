import { useEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ChevronRight, FilePlus2, FolderOpen, Info, Link2, LoaderCircle, Plug, Plus, RefreshCw, Search, Unplug, X } from 'lucide-react'
import {
  EXPORT_KIND_FILTERS, EXPORT_KIND_LABELS, filterExportConversations, visibleSelectionState,
  deselectVisibleConversations, selectVisibleConversations, toggleExportSelection, type ExportKindFilter
} from '../export-center-model'
import type { Conversation, Source } from '../../../../../shared/studio'
import { CheckDot, Modal } from './controls'
import connect from './connect.png'
import folder from './folder.png'

type Props = {
  source: Source; connected: boolean; items: Conversation[]; selected: string[]; busy: boolean
  onSelect: (ids: string[]) => void; onChange: (source: Source) => void; onAdd: () => void
  onHelp: () => void; refresh: () => void; disconnect: () => void
  remove: (id: string) => void; manifest: (id: string, clear: boolean) => void
}

export function Sessions(props: Props) {
  const { source, connected, items, busy, selected, onSelect, onChange, onAdd, onHelp, refresh, disconnect } = props
  const live = source === 'weflow'
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<ExportKindFilter>('all')
  const [detailId, setDetailId] = useState('')
  const detail = items.find(row => detailId === row.id)
  const scroll = useRef<HTMLDivElement>(null)
  const anchor = useRef<string | null>(null)
  const visible = filterExportConversations(items, kind, query)
  const selectState = visibleSelectionState(selected, visible)
  const virtual = useVirtualizer({ getScrollElement: () => scroll.current, count: visible.length,
    estimateSize: () => 66, getItemKey: i => visible[i].id, overscan: 5 })
  useEffect(() => { anchor.current = null; if (scroll.current) scroll.current.scrollTop = 0 }, [kind, query, source])
  useEffect(() => { setKind('all'); setQuery(''); setDetailId('') }, [source, connected])
  return <section className="panel sessions" aria-label="选择会话">
    <div className="split panel-title">
      <h2>选择会话</h2>
      {live ? <div className={'signal' + (connected ? ' connected' : '')}><i/>{connected ? '已连接' : '未连接'}</div>
        : <div className="signal">本机处理</div>}
    </div>
    <div className="segments sources" role="group" aria-label="会话来源">
      <button disabled={busy} aria-pressed={live} onClick={() => onChange('weflow')}><Link2 size={18}/>本机微信</button>
      <button disabled={busy} aria-pressed={!live} onClick={() => onChange('local')}><FolderOpen size={17}/>已有文件</button>
    </div>
    {!items.length ? <div className="welcome">
      <div className={'mascot' + (!live ? ' files' : '')}><img draggable="false" src={live ? connect : folder} alt=""/></div>
      <h3>{live ? connected ? '暂无授权会话' : '读取本机微信' : '打开已有记录'}</h3>
      <p>{live ? connected ? '请在 WeFlow 中检查授权范围' : '连接后选择会话，导出聊天记录和图片' : '支持拖入 JSON、JSONL 和 TXT 文件'}</p>
      <button className="key primary connect" disabled={busy} onClick={live && connected ? refresh : onAdd}>
        {busy ? <LoaderCircle size={20} className="spin"/> : live ? connected ? <RefreshCw size={19}/> : <Plug size={20}/> : <FolderOpen size={19}/>}
        {live ? connected ? '刷新会话' : '读取微信会话' : '选择本地文件'}
      </button>
      <button className="minor tutorial" onClick={live && connected ? disconnect : onHelp}>
        {live ? connected ? '断开连接' : '连接说明' : '支持的文件格式'}<ChevronRight size={15}/>
      </button>
    </div> : <>
      <div className="list-tools">
        <div className="input inset search">
          <Search size={17}/>
          <input aria-label="搜索会话" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索会话名称或账号" type="search" maxLength={120}/>
        </div>
        <button className="key round" title={live ? '刷新会话' : '继续添加文件'} aria-label={live ? '刷新会话' : '继续添加文件'}
          disabled={busy} onClick={live ? refresh : onAdd}>{live ? <RefreshCw size={17}/> : <FilePlus2 size={17}/>}</button>
      </div>
      <div className="filters" role="group" aria-label="筛选会话">
        {EXPORT_KIND_FILTERS.filter(f => live || f.id !== 'official').map(f =>
          <button key={f.id} aria-pressed={kind === f.id} onClick={() => setKind(f.id)}>{f.label}</button>)}
      </div>
      <div className="split list-head">
        <button className="minor" disabled={!visible.length} onClick={() => onSelect(selectState === 'all'
          ? deselectVisibleConversations(selected, visible) : selectVisibleConversations(selected, visible))}>
          <CheckDot checked={selectState === 'all'} partial={selectState === 'some'}/>
          {selectState === 'all' ? '取消全选' : '全选'}（{visible.length}）
        </button>
        <span>已选 {selected.length}</span>
      </div>
      <div className="conversation-list" ref={scroll} role="group" aria-label="可导出会话">
        {!visible.length ? <p className="empty">没有匹配的会话</p> :
        <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
          {virtual.getVirtualItems().map(item => {
            const row = visible[item.index], active = selected.includes(row.id)
            return <div key={row.id} className={'conversation' + (active ? ' chosen' : '')}
              style={{ top: item.start, height: item.size - 5 }}>
              <button aria-pressed={active} title={row.filename || row.name} onClick={event => {
                onSelect(toggleExportSelection(selected, row.id, event.shiftKey ? { anchorId: anchor.current, rows: visible } : undefined))
                anchor.current = row.id
              }}>
                <span className={'avatar tone-' + (row.name.codePointAt(0) || 0) % 6}>{Array.from(row.name)[0]}</span>
                <span className="chat-text"><b>{row.name}</b>
                  <small>{EXPORT_KIND_LABELS[row.kind]}{live ? ' · ' + row.id : ' · ' + row.count?.toLocaleString() + ' 条消息'}</small>
                </span>
                <CheckDot checked={active}/>
              </button>
              {!live && <button className="minor detail-btn" aria-label={'查看文件设置 ' + row.name} onClick={() => setDetailId(row.id)}><Info size={17}/></button>}
            </div>
          })}
        </div>}
      </div>
      <div className="split list-foot">
        {live ? <button className="minor" onClick={disconnect}><Unplug size={15}/>断开连接</button>
          : <button className="minor" onClick={onAdd}><Plus size={16}/>添加文件</button>}
        <button className="minor" disabled={selected.length === 0} onClick={() => onSelect([])}>清空选择</button>
      </div>
    </>}
    {detail && <Modal title="会话详情" close={() => setDetailId('')}>
      <h3 className="break">{detail.filename}</h3>
      <p className="fineprint">{detail.count?.toLocaleString()} 条消息　{detail.firstDate} {detail.lastDate && '至 ' + detail.lastDate}</p>
      {Boolean(detail.missingDates) && <p className="fineprint">{detail.missingDates} 条消息无时间，选择「全部时间」可保留。</p>}
      {detail.textOnly ? <p className="fineprint">纯文字会话，不含媒体附件。</p> : <div className="manifest">
        <b>附件清单</b><p className="break">{detail.manifest || '未指定清单，按消息中的相对路径读取附件。'}</p>
        <button className="minor" onClick={() => props.manifest(detail.id, true)} disabled={!detail.manifest}>移除清单</button>
        <button className="minor" onClick={() => props.manifest(detail.id, false)}><FolderOpen size={16}/>{detail.manifest ? '重新选择' : '选择清单'}</button>
      </div>}
      <div className="dialog-actions split">
        <button className="minor danger" onClick={() => { props.remove(detail.id); setDetailId('') }}><X size={16}/>从列表移除</button>
        <button className="key plain" onClick={() => setDetailId('')}>完成</button>
      </div>
    </Modal>}
  </section>
}
