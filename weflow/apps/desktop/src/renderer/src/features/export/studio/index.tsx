import { useEffect, useMemo, useRef, useState, type PointerEvent, type DragEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { Check, CircleAlert, CircleHelp, FilePlus2, History as HistoryIcon, Moon, Sun, X } from 'lucide-react'
import { LOCAL_FORMATS, MORE_FORMATS, type Info, type JobProgress, type Library, type Receipt, type Scope, type Source } from '../../../../../shared/studio'
import { api } from './controls'
import { Sessions, SelectedSessions } from './Sessions'
import { Preview } from './Preview'
import { isOffered, rangeLimits, Settings, type Range } from './Settings'
import { Footer, Help, History } from './Results'
import logo from './logo.svg'
import './studio.css'
import './sessions.css'
import './settings.css'
import './preview.css'
import './responsive.css'

const initial: Info = { platform: '', canLaunch: false, connected: false, ocr: false, destination: '', formats: [], version: '' }
const empty = (): Library => ({ items: [], warnings: [] })
const message = (error: unknown) => error instanceof Error ? error.message : '操作未完成，请重试。'
const defaults: Scope = {
  source: 'native', ids: [], format: 'html', media: ['image'],
  transcribe: false, insights: false, articles: false, ocr: false, incremental: true
}

function illuminate(event: PointerEvent<HTMLElement>) {
  if (event.pointerType === 'touch' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const key = (event.target as HTMLElement).closest<HTMLElement>('button.key')
  if (!key || key.matches(':disabled')) return
  const box = key.getBoundingClientRect()
  key.style.setProperty('--spot-x', ((event.clientX - box.left) * 100 / box.width) + '%')
  key.style.setProperty('--spot-y', ((event.clientY - box.top) * 100 / box.height) + '%')
}

function App() {
  const [info, setInfo] = useState(initial)
  const [dark, setDark] = useState(() => localStorage.getItem('theme') === 'dark')
  const [libraries, setLibraries] = useState<Record<Source, Library>>({ native: empty(), local: empty() })
  const [selection, setSelection] = useState<Record<Source, string[]>>({ native: [], local: [] })
  // Opening a conversation never adds it to the export list.
  const [previewId, setPreviewId] = useState('')
  const [step, setStep] = useState<'select' | 'settings'>('select')
  const [settings, setSettings] = useState(defaults)
  const source = settings.source
  const selected = selection[source]
  const library = libraries[source]
  const [range, setRange] = useState<Range>({ preset: 'all', start: '', end: '' })
  const [modal, setModal] = useState<'history' | 'help' | null>(null)
  const [notice, setNotice] = useState('')
  const [progress, setProgress] = useState<JobProgress | null>(null)
  const [records, setRecords] = useState<Receipt[]>([])
  const [result, setResult] = useState<Receipt | null>(null)
  const [loading, setLoading] = useState('')
  const [dragging, setDragging] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const exclusive = useRef(false)
  const busy = Boolean(loading || progress)
  const ready = Boolean(info.platform && selected.length && isOffered(source, settings.format, info))
  const configuring = step === 'settings' && selected.length > 0
  const preview = useMemo(() => library.items.find(row => row.id === previewId), [library.items, previewId])
  const previewOnly = source === 'native' && library.accounts?.some(account =>
    account.status === 'cached' && (preview?.accountId === account.id || preview?.id.startsWith('native:' + account.id + ':')))
  const mac = info.platform === 'darwin'
  const close = () => setModal(null)
  const selectedIds = useMemo(() => new Set(selected), [selected])
  const selectedRows = useMemo(() => library.items.filter(item => selectedIds.has(item.id)), [library.items, selectedIds])
  const incremental = source === 'native' && settings.incremental !== false
  const textOnly = incremental || (source === 'local' && selected.length > 0 && selectedRows.every(item => item.textOnly))
  const noDate = source === 'local' && selectedRows.some(item => item.missingDates)
  const scope: Scope = { ...settings, ids: selected, ...rangeLimits(range),
    ...(textOnly ? { media: [], ocr: false, transcribe: false } : {}) }

  useEffect(() => {
    if (!api) { setNotice('请使用桌面应用打开导出助手。'); return }
    void api.info().then(setInfo).catch(e => setNotice(message(e)))
    // Read-only cache restore: never scans Weixin.exe. A manual "重新读取本机微信"
    // is the only action that refreshes account data.
    void api.nativeCached().then(cached => {
      if (cached.items.length) { switchSource('native'); sync('native', cached) }
    }).catch(() => {})
    return api.onProgress(setProgress)
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    localStorage.setItem('theme', dark ? 'dark' : 'light')
    api?.theme(dark)
  }, [dark])
  function edit() { setResult(null); setNotice('') }
  function select(ids: string[]) {
    edit()
    if (configuring && !ids.length) back()
    setSelection(old => ({ ...old, [source]: ids }))
  }
  function back() {
    if (busy) return
    edit()
    // In single-pane mode, go back to the list rather than covering it with the last preview.
    if (window.matchMedia('(max-width: 712px)').matches) setPreviewId('')
    setStep('select')
  }
  function next() {
    if (busy || !selected.length || configuring) return
    edit()
    setStep('settings')
  }
  function change(diff: Partial<Scope>) {
    edit()
    setSettings(before => ({ ...before, ...diff }))
  }
  function switchSource(next: Source, state = info) {
    if (next !== source) setPreviewId('')
    setStep('select')
    if (isOffered(next, settings.format, state)) change({ source: next })
    else {
      const first = [...LOCAL_FORMATS, ...MORE_FORMATS.map(f => f.id)].find(id => isOffered(next, id, state))
      change({ source: next, format: first || 'html', insights: false, ocr: false, articles: false })
      if (!first) setNotice('当前连接未提供可用的导出格式。')
    }
  }
  function sync(which: Source, updated: Library, selectNew = false) {
    const valid = new Set(updated.items.map(row => row.id))
    if (which === source && !valid.has(previewId)) setPreviewId('')
    const existed = new Set(libraries[which].items.map(row => row.id))
    setLibraries(libs => ({ ...libs, [which]: updated }))
    setSelection(prev => ({
      ...prev, [which]: [...prev[which].filter(id => valid.has(id)),
        ...(selectNew ? updated.items.filter(row => !existed.has(row.id)).map(row => row.id) : [])]
    }))
    if (updated.warnings.length) setNotice(updated.warnings.slice(0, 3).join('　') +
      (updated.warnings.length > 3 ? '　共 ' + updated.warnings.length + ' 项提示' : ''))
  }
  async function perform(action: () => Promise<void>, label = '正在处理') {
    if (exclusive.current) return
    exclusive.current = true
    setLoading(label)
    edit()
    try { await action() }
    catch (e) { setNotice(message(e)) }
    finally { exclusive.current = false; setLoading('') }
  }
  function importLocal(files?: File[]) {
    void perform(async () => {
      const updated = await api.importFiles(files)
      if (updated.items.length) switchSource('local')
      sync('local', updated, true)
    }, '正在添加文件')
  }
  function loadNative() {
    void perform(async () => {
      const updated = await api.nativeLibrary()
      switchSource('native')
      sync('native', updated)
    }, '正在读取会话')
  }
  function chooseDirectory() {
    void perform(async () => {
      const destination = await api.chooseDirectory()
      setInfo(prev => ({ ...prev, destination }))
    }, '正在选择保存位置')
  }
  async function start() {
    if (!configuring || !ready || result || exclusive.current) return
    exclusive.current = true
    edit()
    setCancelling(false)
    setProgress({ phase: 'request' })
    try {
      const receipt = await api.export({ ...scope, ...rangeLimits(range) })
      setRecords(old => [receipt, ...old.slice(0, 49)])
      setResult(receipt)
    } catch (e) { setNotice(message(e)) }
    finally { setProgress(null); exclusive.current = false }
  }
  const cancel = () => {
    setCancelling(true)
    void api.cancel().catch(e => { setNotice(message(e)); setCancelling(false) })
  }

  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (document.querySelector('dialog[open]') || event.repeat || event.isComposing) return
      if (event.key === 'Escape') {
        if (notice) setNotice('')
        else if (dragging) setDragging(false)
        else if (result) setResult(null)
        else if (!busy && !(event.target instanceof HTMLInputElement)) {
          if (configuring) back()
          else setPreviewId('')
        }
      }
      if (busy || !(mac ? event.metaKey : event.ctrlKey)) return
      if (event.key.toLowerCase() === 'o') { event.preventDefault(); importLocal() }
      if (event.key === 'Enter') {
        event.preventDefault()
        if (configuring) void start()
        else next()
      }
    }
    window.addEventListener('keydown', key)
    const block = (e: globalThis.DragEvent) => e.preventDefault()
    window.addEventListener('drop', block)
    window.addEventListener('dragover', block)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('drop', block)
      window.removeEventListener('dragover', block)
    }
  })
  function drag(e: DragEvent<HTMLElement>) {
    e.preventDefault()
    const allowed = !busy && !document.querySelector('dialog[open]') && e.dataTransfer.types.includes('Files')
    e.dataTransfer.dropEffect = allowed ? 'copy' : 'none'
    if (e.type === 'drop') {
      setDragging(false)
      if (allowed) importLocal(Array.from(e.dataTransfer.files))
    } else setDragging(allowed)
  }
  return <div className={'app ' + info.platform} onPointerMove={illuminate}
    onDragOver={drag} onDrop={drag} onDragLeave={e => {
      if (!e.relatedTarget || !e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false)
    }}>
    <header className="toolbar">
      <div className="brand"><img src={logo} alt="" draggable="false"/><h1>聊天导出助手</h1></div>
      <nav className="steps" aria-label="导出步骤">
        <button disabled={busy || !configuring} aria-current={!configuring ? 'step' : undefined}
          className={configuring ? 'complete' : ''} onClick={back}>
          <span>{configuring ? <Check size={14} strokeWidth={3}/> : 1}</span>选择会话
        </button>
        <i aria-hidden="true"/>
        <button disabled={busy || configuring || !selected.length} aria-current={configuring ? 'step' : undefined}
          onClick={next}><span>2</span>导出设置</button>
      </nav>
      <div className="tools">
        <button className="key compact history" title="导出记录" aria-label="导出记录" onClick={() => setModal('history')}>
          <HistoryIcon size={17}/><span>导出记录</span>
        </button>
        <button className="key round" title={dark ? '浅色模式' : '深色模式'} aria-label={dark ? '浅色模式' : '深色模式'}
          onClick={() => setDark(!dark)}>{dark ? <Sun size={18}/> : <Moon size={18}/>}</button>
        <button className="key round" title="导出指南" aria-label="导出指南" onClick={() => setModal('help')}><CircleHelp size={19}/></button>
      </div>
    </header>
    <div className={'workbench' + (configuring ? ' configuring' : preview ? ' has-preview' : '')} inert={busy} aria-busy={busy}>
      <Sessions source={source} accounts={library.accounts} items={library.items} busy={busy} selected={selected}
        previewId={previewId} onPreview={setPreviewId} onSelect={select} onChange={switchSource}
        onAdd={() => source === 'native' ? loadNative() : importLocal()} onHelp={() => setModal('help')}
        refresh={loadNative}
        remove={id => void perform(async () => sync('local', await api.remove([id])))}
        manifest={(id, clear) => void perform(async () => sync('local', await api.manifest(id, clear)))}/>
      {configuring ? <>
        <SelectedSessions rows={selectedRows} back={back} remove={id => select(selected.filter(value => value !== id))}/>
        <Settings textOnly={textOnly} noDate={noDate} scope={scope} info={info} range={range} setRange={r => { edit(); setRange(r) }} change={change}
          chooseDirectory={chooseDirectory}/>
      </> : <Preview row={preview} hasItems={library.items.length > 0} source={source}
        selected={selectedIds.has(previewId)} readOnly={Boolean(previewOnly)} close={() => setPreviewId('')}
        toggle={() => { if (preview && !previewOnly) select(selectedIds.has(preview.id)
          ? selected.filter(id => id !== preview.id) : [...selected, preview.id]) }}/>}
    </div>
    <Footer scope={scope} ready={ready} start={() => void start()} progress={progress} cancel={cancel}
      configuring={configuring} back={back} next={next}
      cancelling={cancelling} loading={loading} result={result} dismiss={edit} showHistory={() => setModal('history')}
      openFolder={() => result && void api.reveal(result.id, 'folder').catch(e => setNotice(message(e)))}
      shortcut={(mac ? '⌘' : 'Ctrl') + ' + Enter'}/>
    {notice && <aside className="notice" role="alert">
      <CircleAlert size={18}/><span>{notice}</span>
      <button className="minor" aria-label="关闭提示" onClick={() => setNotice('')}><X size={17}/></button>
    </aside>}
    {dragging && <div className="drop-zone"><FilePlus2 size={45}/>松开以添加 JSON、JSONL 或 TXT 聊天记录</div>}
    {modal === 'history' && <History records={records} close={close}/>}
    {modal === 'help' && <Help info={info} close={close}/>}
  </div>
}

createRoot(document.getElementById('studio')!).render(<App/>)
