import { useEffect, useMemo, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ChevronRight, CircleUserRound, FilePlus2, FolderOpen, Info, LoaderCircle, LockKeyhole, MessagesSquare, PencilLine, Plug, RefreshCw, Search, X } from 'lucide-react'
import {
  EXPORT_KIND_FILTERS, filterExportConversations, visibleSelectionState,
  deselectVisibleConversations, selectVisibleConversations, toggleExportSelection, type ExportKindFilter
} from '../export-center-model'
import type { AccountInfo, Conversation, Source } from '../../../../../shared/studio'
import { CheckDot, Modal } from './controls'
import { Avatar, ConversationLabel } from './Preview'
import connect from './connect.png'
import folder from './folder.png'

const noAccounts: AccountInfo[] = []
type Props = {
  source: Source; accounts?: AccountInfo[]; items: Conversation[]; selected: string[]; busy: boolean
  previewId: string; onPreview: (id: string) => void
  onSelect: (ids: string[]) => void; onChange: (source: Source) => void; onAdd: () => void
  onHelp: () => void; refresh: () => void
  remove: (id: string) => void; manifest: (id: string, clear: boolean) => void
}

const rowSize = 58

export function Sessions(props: Props) {
  const { source, accounts = noAccounts, items, busy, selected, onSelect, onChange, onAdd, onHelp,
    refresh, remove, manifest, previewId, onPreview } = props
  const direct = source === 'native'
  const connectedNow = direct ? items.length > 0 : false
  const [activeAccount, setActiveAccount] = useState('')
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<ExportKindFilter>('all')
  const [detailId, setDetailId] = useState('')
  const detail = items.find(row => detailId === row.id)
  const scroll = useRef<HTMLDivElement>(null)
  const anchor = useRef<string | null>(null)
  const lastAccounts = useRef(noAccounts)
  const currentAccount = accounts.find(account => account.id === activeAccount)
  const selectable = !direct || currentAccount?.status !== 'cached'
  const accountStatusLabel = (status: AccountInfo['status']) => status === 'unlocked' ? '已解锁' : status === 'offline' ? '离线可用' : '仅预览'
  const accountItems = useMemo(() => direct && accounts.length
    ? items.filter(row => row.accountId === activeAccount || row.id.startsWith('native:' + activeAccount + ':')) : items,
  [items, direct, activeAccount, accounts])
  const visible = useMemo(() => filterExportConversations(accountItems, kind, query), [accountItems, kind, query])
  const checked = useMemo(() => new Set(selected), [selected])
  const selectState = useMemo(() => visibleSelectionState(selected, visible), [selected, visible])
  const virtual = useVirtualizer({ getScrollElement: () => scroll.current, count: visible.length,
    estimateSize: () => rowSize, getItemKey: i => visible[i].id, overscan: 5 })
  function toggle(id: string, shift: boolean) {
    if (!selectable) return
    onSelect(toggleExportSelection(selected, id, shift ? { anchorId: anchor.current, rows: visible } : undefined))
    anchor.current = id
  }
  useEffect(() => { anchor.current = null; if (scroll.current) scroll.current.scrollTop = 0 }, [kind, query, source, activeAccount])
  useEffect(() => {
    // A source tab change does not replace the account list or its previous selection.
    if (!direct || lastAccounts.current === accounts) return
    lastAccounts.current = accounts
    // A fresh manual read marks exactly the current WeChat login as unlocked.
    // Prefer it after refresh; otherwise keep/view the selected cached account.
    const preferred = accounts.find(account => account.status === 'unlocked') || accounts.find(account => account.status === 'offline')
    if (preferred) {
      setActiveAccount(preferred.id)
      if (activeAccount !== preferred.id && selected.length) onSelect([])
    } else {
      if (accounts.length && selected.length) onSelect([])
      setActiveAccount(previous => accounts.some(account => account.id === previous) ? previous : (accounts[0]?.id || ''))
    }
  }, [direct, accounts, activeAccount, selected.length, onSelect])
  useEffect(() => { setKind('all'); setQuery(''); setDetailId(''); onPreview('') }, [source, connectedNow, activeAccount])
  return <section className="panel sessions" aria-label="选择会话">
    <div className="split panel-title">
      <h2>选择会话</h2>
      {direct ? <div className={'signal' + (currentAccount?.status === 'unlocked' ? ' connected' : '')}><i/>{connectedNow ? (currentAccount?.status === 'unlocked' ? '当前账号已解锁' : currentAccount?.status === 'offline' ? '离线可用' : '仅预览缓存') : '待读取'}</div>
        : <div className="signal">本机处理</div>}
    </div>
    <div className="segments sources" role="group" aria-label="会话来源">
      <button disabled={busy} aria-pressed={direct} onClick={() => onChange('native')}><MessagesSquare size={17}/>本机微信</button>
      <button disabled={busy} aria-pressed={!direct} onClick={() => onChange('local')}><FolderOpen size={16}/>已有文件</button>
    </div>
    {direct && accounts.length > 0 && <div className="account-tabs" role="tablist" aria-label="微信账号">
      {accounts.map(account => <button key={account.id} role="tab" aria-selected={account.id === activeAccount}
        className={(account.id === activeAccount ? 'active ' : '') + account.status} title={account.label + ' · ' + account.id}
        onClick={() => { if (account.id !== activeAccount) { setActiveAccount(account.id); onSelect([]) } }}>
        <CircleUserRound size={17}/>
        <span className="account-name">{account.label}</span>
        <small>{account.itemCount.toLocaleString('zh-CN')}{accounts.length > 1 ? ' 会话 · ' + accountStatusLabel(account.status) : ' 个会话'}</small>
      </button>)}
    </div>}
    {direct && currentAccount?.status === 'cached' && <p className="account-note">当前账号仅可预览，无法导出。</p>}
    {direct && currentAccount?.status === 'offline' && <p className="account-note offline-note">离线模式下可导出文字和结构化消息。</p>}
    {!items.length ? <div className="welcome">
      <div className={'mascot' + (!direct ? ' files' : '')}><img draggable="false" src={direct ? connect : folder} alt=""/></div>
      <h3>{direct ? '读取本机微信' : '打开已有记录'}</h3>
      <p>{direct ? '会话列表和预览仅在本机显示。' : '支持拖入 JSON、JSONL 和 TXT 文件'}</p>
      <button className="key primary connect" disabled={busy} onClick={onAdd}>
        {busy ? <LoaderCircle size={20} className="spin"/> : direct ? <Plug size={20}/> : <FolderOpen size={19}/>}
        {direct ? '读取微信会话' : '选择本地文件'}
      </button>
      <button className="minor tutorial" onClick={onHelp}>
        {direct ? '直读说明' : '支持的文件格式'}<ChevronRight size={15}/>
      </button>
    </div> : <>
      <div className="list-tools">
        <div className="input inset search">
          <Search size={17}/>
          <input aria-label="搜索会话" value={query} onChange={e => setQuery(e.target.value)} placeholder="搜索会话名称或账号" type="search" maxLength={120}/>
        </div>
        <button className="key round" title={direct ? '重新读取本机微信' : '继续添加文件'} aria-label={direct ? '重新读取本机微信' : '继续添加文件'}
          disabled={busy} onClick={direct ? refresh : onAdd}>{direct ? <RefreshCw size={17}/> : <FilePlus2 size={17}/>}</button>
      </div>
      <div className="filters" role="group" aria-label="筛选会话">
        {EXPORT_KIND_FILTERS.filter(f => direct || f.id !== 'official').map(f =>
          <button key={f.id} aria-pressed={kind === f.id} onClick={() => setKind(f.id)}>{f.label}</button>)}
      </div>
      <div className="split list-head">
        <button className="minor select-all" disabled={!selectable || !visible.length} onClick={() => onSelect(selectState === 'all'
          ? deselectVisibleConversations(selected, visible) : selectVisibleConversations(selected, visible))}>
          <CheckDot checked={selectState === 'all'} partial={selectState === 'some'}/>
          {selectState === 'all' ? '取消全选' : '全选'}（{visible.length.toLocaleString('zh-CN')}）
        </button>
        {selected.length > 0 ? <button className="minor" onClick={() => onSelect([])}>清空选择</button> : <span>{selectable ? '勾选加入导出' : '仅可预览'}</span>}
      </div>
      <div className="conversation-list" ref={scroll} role="group" aria-label="可导出会话">
        {!visible.length ? <p className="empty">没有匹配的会话</p> :
        <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
          {virtual.getVirtualItems().map(item => {
            const row = visible[item.index], active = checked.has(row.id)
            return <div key={row.id} className={'conversation' + (active ? ' chosen' : '') + (row.id === previewId ? ' viewing' : '')}
              style={{ top: item.start, height: item.size - 2 }}>
              {selectable ? <button className="check-row" role="checkbox" aria-checked={active}
                aria-label={'选择 ' + row.name} title={active ? '取消选择' : '选择此会话'}
                onClick={event => toggle(row.id, event.shiftKey)}><CheckDot checked={active}/></button>
                : <span className="lock-mark" aria-label="仅预览"><LockKeyhole size={14}/></span>}
              <button className="preview-row" aria-current={previewId === row.id} aria-label={'预览 ' + row.name}
                title={row.filename || row.name} onClick={event => {
                if (event.shiftKey && selectable) toggle(row.id, true)
                else { onPreview(row.id); anchor.current = row.id }
              }}>
                <Avatar row={row}/>
                <ConversationLabel row={row}/>
                {direct && <ChevronRight className="row-arrow" size={16}/>}
              </button>
              {!direct && <button className="minor detail-btn" aria-label={'查看文件设置 ' + row.name} onClick={() => setDetailId(row.id)}><Info size={17}/></button>}
            </div>
          })}
        </div>}
      </div>
    </>}
    {detail && <Modal title="会话详情" close={() => setDetailId('')}>
      <h3 className="break">{detail.filename}</h3>
      <p className="fineprint">{detail.count?.toLocaleString()} 条消息　{detail.firstDate} {detail.lastDate && '至 ' + detail.lastDate}</p>
      {Boolean(detail.missingDates) && <p className="fineprint">{detail.missingDates} 条消息无时间，选择「全部时间」可保留。</p>}
      {detail.textOnly ? <p className="fineprint">纯文字会话，不含媒体附件。</p> : <div className="manifest">
        <b>附件清单</b><p className="break">{detail.manifest || '未指定清单，按消息中的相对路径读取附件。'}</p>
        <button className="minor" onClick={() => manifest(detail.id, true)} disabled={!detail.manifest}>移除清单</button>
        <button className="minor" onClick={() => manifest(detail.id, false)}><FolderOpen size={16}/>{detail.manifest ? '重新选择' : '选择清单'}</button>
      </div>}
      <div className="dialog-actions split">
        <button className="minor danger" onClick={() => { remove(detail.id); setDetailId('') }}><X size={16}/>从列表移除</button>
        <button className="key plain" onClick={() => setDetailId('')}>完成</button>
      </div>
    </Modal>}
  </section>
}

export function SelectedSessions({ rows, back, remove }: {
  rows: Conversation[]; back: () => void; remove: (id: string) => void
}) {
  const scroll = useRef<HTMLDivElement>(null)
  const list = useVirtualizer({ getScrollElement: () => scroll.current, count: rows.length,
    estimateSize: () => rowSize, getItemKey: i => rows[i].id, overscan: 5 })
  return <section className="panel review" aria-label="已选会话">
    <div className="split panel-title">
      <h2>已选会话 <span className="badge">{rows.length.toLocaleString('zh-CN')}</span></h2>
      <button className="minor" onClick={back}><PencilLine size={14}/>修改选择</button>
    </div>
    <div className="conversation-list" ref={scroll} role="list" aria-label="待导出的会话">
      <div style={{ height: list.getTotalSize(), position: 'relative' }}>
        {list.getVirtualItems().map(item => {
          const row = rows[item.index]
          return <div key={row.id} className="conversation" role="listitem" aria-setsize={rows.length}
            aria-posinset={item.index + 1} style={{ top: item.start, height: item.size - 2 }}>
            <Avatar row={row}/>
            <ConversationLabel row={row}/>
            <button className="minor detail-btn" aria-label={'取消选择 ' + row.name} title="取消选择"
              onClick={() => remove(row.id)}><X size={16}/></button>
          </div>
        })}
      </div>
    </div>
  </section>
}
