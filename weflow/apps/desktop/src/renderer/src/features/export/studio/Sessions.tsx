import { useEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { ChevronRight, Database, FilePlus2, FolderOpen, Info, LoaderCircle, Plug, Plus, RefreshCw, Search, X } from 'lucide-react'
import {
  EXPORT_KIND_FILTERS, EXPORT_KIND_LABELS, filterExportConversations, visibleSelectionState,
  deselectVisibleConversations, selectVisibleConversations, toggleExportSelection, type ExportKindFilter
} from '../export-center-model'
import type { AccountInfo, Conversation, Source } from '../../../../../shared/studio'
import { CheckDot, Modal } from './controls'
import connect from './connect.png'
import folder from './folder.png'

type Props = {
  source: Source; accounts: AccountInfo[]; items: Conversation[]; selected: string[]; busy: boolean
  onSelect: (ids: string[]) => void; onChange: (source: Source) => void; onAdd: () => void
  onHelp: () => void; refresh: () => void
  remove: (id: string) => void; manifest: (id: string, clear: boolean) => void
}

function Avatar({ row, large = false }: { row: Conversation; large?: boolean }) {
  const initial = Array.from(row.name)[0] || '?'
  return <span className={(large ? 'avatar preview-avatar' : 'avatar') + (row.avatarUri ? ' has-image' : ' tone-' + (row.name.codePointAt(0) || 0) % 6)}>
    {row.avatarUri ? <img src={row.avatarUri} alt="" draggable={false}/> : initial}
  </span>
}

export function Sessions(props: Props) {
  const { source, accounts, items, busy, selected, onSelect, onChange, onAdd, onHelp, refresh, remove, manifest } = props
  const direct = source === 'native'
  const connectedNow = direct ? items.length > 0 : false
  const [activeAccount, setActiveAccount] = useState('')
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState<ExportKindFilter>('all')
  const [detailId, setDetailId] = useState('')
  const [previewId, setPreviewId] = useState('')
  const detail = items.find(row => detailId === row.id)
  const preview = items.find(row => previewId === row.id)
  const scroll = useRef<HTMLDivElement>(null)
  const anchor = useRef<string | null>(null)
  const currentAccount = accounts.find(account => account.id === activeAccount)
  const selectable = !direct || currentAccount?.status !== 'cached'
  const accountStatusLabel = (status?: AccountInfo['status']) => status === 'unlocked' ? '当前已解锁' : status === 'offline' ? '离线可用' : '仅预览缓存'
  const accountItems = direct && accounts.length
    ? items.filter(row => row.accountId === activeAccount || row.id.startsWith('native:' + activeAccount + ':')) : items
  const visible = filterExportConversations(accountItems, kind, query)
  const selectState = visibleSelectionState(selected, visible)
  const virtual = useVirtualizer({ getScrollElement: () => scroll.current, count: visible.length,
    estimateSize: () => 66, getItemKey: i => visible[i].id, overscan: 5 })
  useEffect(() => { anchor.current = null; if (scroll.current) scroll.current.scrollTop = 0 }, [kind, query, source, activeAccount])
  useEffect(() => {
    if (!direct) return
    // A fresh manual read marks exactly the current WeChat login as unlocked.
    // Prefer it after refresh; otherwise keep/view the selected cached account.
    const preferred = accounts.find(account => account.status === 'unlocked') || accounts.find(account => account.status === 'offline')
    if (preferred) {
      setActiveAccount(preferred.id)
      onSelect([])
    } else {
      setActiveAccount(previous => accounts.some(account => account.id === previous) ? previous : (accounts[0]?.id || ''))
    }
  }, [accounts])
  useEffect(() => { setKind('all'); setQuery(''); setDetailId(''); setPreviewId('') }, [source, connectedNow])
  return <section className="panel sessions" aria-label="选择会话">
    <div className="split panel-title">
      <h2>选择会话</h2>
      {direct ? <div className={'signal' + (currentAccount?.status === 'unlocked' ? ' connected' : '')}><i/>{connectedNow ? (currentAccount?.status === 'unlocked' ? '当前账号已解锁' : currentAccount?.status === 'offline' ? '离线密钥可用' : '上次读取缓存') : '待读取'}</div>
        : <div className="signal">本机处理</div>}
    </div>
    <div className="segments sources" role="group" aria-label="会话来源">
      <button disabled={busy} aria-pressed={direct} onClick={() => onChange('native')}><Database size={17}/>本机微信</button>
      <button disabled={busy} aria-pressed={!direct} onClick={() => onChange('local')}><FolderOpen size={16}/>已有文件</button>
    </div>
    {direct && accounts.length > 0 && <div className="account-tabs" role="tablist" aria-label="微信账号">
      {accounts.map(account => <button key={account.id} role="tab" aria-selected={account.id === activeAccount}
        className={(account.id === activeAccount ? 'active ' : '') + account.status} title={account.label + ' · ' + account.id}
        onClick={() => { setActiveAccount(account.id); onSelect([]); setQuery(''); setKind('all'); setPreviewId(''); setDetailId('') }}>
        <span className="account-name">{account.label}</span>
        <small>{account.itemCount} 会话 · {accountStatusLabel(account.status)}</small>
      </button>)}
    </div>}
    {direct && currentAccount?.status === 'cached' && <p className="account-note">这是上次读取的预览缓存，没有可用的离线数据库密钥，不能导出。请切换到该微信账号登录，再点「重新读取本机微信」；成功后会自动保存离线密钥。</p>}
    {direct && currentAccount?.status === 'offline' && <p className="account-note offline-note">此账号正在使用本机 DPAPI 加密缓存的数据库密钥离线读取：微信无需保持该账号登录，可直接增量导出文字和结构化记录。</p>}
    {!items.length ? <div className="welcome">
      <div className={'mascot' + (!direct ? ' files' : '')}><img draggable="false" src={direct ? connect : folder} alt=""/></div>
      <h3>{direct ? '读取本机微信' : '打开已有记录'}</h3>
      <p>{direct ? '只读解密，本机预览会话与头像；默认增量维护同一份归档' : '支持拖入 JSON、JSONL 和 TXT 文件'}</p>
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
                if (direct && !selectable) { setPreviewId(row.id); return }
                onSelect(toggleExportSelection(selected, row.id, event.shiftKey ? { anchorId: anchor.current, rows: visible } : undefined))
                anchor.current = row.id
                if (!event.shiftKey) setPreviewId(row.id)
              }}>
                <Avatar row={row}/>
                <span className="chat-text"><b>{row.name}</b>
                  <small>{EXPORT_KIND_LABELS[row.kind]} · {row.count?.toLocaleString()} 条消息</small>
                </span>
                {selectable ? <CheckDot checked={active}/> : <span className="lock-mark" aria-hidden="true"/>}
              </button>
              {!direct && <button className="minor detail-btn" aria-label={'查看文件设置 ' + row.name} onClick={() => setDetailId(row.id)}><Info size={17}/></button>}
            </div>
          })}
        </div>}
      </div>
      <div className="split list-foot">
        {direct ? <button className="minor" onClick={refresh}><RefreshCw size={15}/>重新读取本机微信</button>
          : <button className="minor" onClick={onAdd}><Plus size={16}/>添加文件</button>}
        <button className="minor" disabled={selected.length === 0} onClick={() => onSelect([])}>清空选择</button>
      </div>
    </>}
    {preview && <Modal title={'聊天预览 · ' + preview.name} large close={() => setPreviewId('')}>
      <div className="preview-head">
        <Avatar row={preview} large/>
        <div><b>{preview.name}</b><p className="fineprint">{EXPORT_KIND_LABELS[preview.kind]} · {preview.count?.toLocaleString()} 条消息 · {preview.firstDate}{preview.lastDate && ' 至 ' + preview.lastDate}</p></div>
      </div>
      <p className="fineprint preview-note">最近 {preview.previewMessages?.length || 0} 条消息（最多 30 条，仅本机预览；完整内容按导出格式保存）。</p>
      <div className="preview-thread" role="log" aria-label="最近消息预览">
        {preview.previewMessages?.length ? preview.previewMessages.map((message, index) =>
          <div className={'preview-message type-' + message.type} key={index}>
            <div className="preview-by"><strong>{message.sender}</strong><time>{message.time.replace('T', ' ')}</time></div>
            <div className="preview-body">{message.body}</div>
          </div>) : <p className="empty">这个会话暂时没有可预览的消息。</p>}
      </div>
      <div className="dialog-actions split">
        <button className="minor" onClick={() => onSelect(toggleExportSelection(selected, preview.id))}>
          {selected.includes(preview.id) ? '取消选择此会话' : '选择此会话'}
        </button>
        <button className="key primary" onClick={() => setPreviewId('')}>关闭预览</button>
      </div>
    </Modal>}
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
