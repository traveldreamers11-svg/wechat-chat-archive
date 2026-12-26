import { useEffect, useRef, useState, type PointerEvent, type DragEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { CircleAlert, CircleHelp, FilePlus2, History as HistoryIcon, Moon, Sun, X } from 'lucide-react'
import { LOCAL_FORMATS, MORE_FORMATS, type Info, type JobProgress, type Library, type Receipt, type Scope, type Source } from '../../../../../shared/studio'
import { api, Connect } from './controls'
import { Sessions } from './Sessions'
import { isOffered, rangeLimits, Settings, type Range } from './Settings'
import { Footer, Help, History } from './Results'
import logo from './logo.svg'
import './studio.css'
import './responsive.css'

const initial: Info = { platform: '', canLaunch: false, connected: false, ocr: false, destination: '', formats: [], version: '' }
const empty = (): Library => ({ items: [], warnings: [] })
const message = (error: unknown) => error instanceof Error ? error.message : '操作未完成，请重试。'
const defaults: Scope = {
  source: 'weflow', ids: [], format: 'html', media: ['image'],
  transcribe: false, insights: false, articles: false, ocr: false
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
  const [libraries, setLibraries] = useState({ local: empty(), weflow: empty() })
  const [selection, setSelection] = useState<Record<Source, string[]>>({ weflow: [], local: [] })
  const [settings, setSettings] = useState(defaults)
  const source = settings.source
  const selected = selection[source]
  const library = libraries[source]
  const [range, setRange] = useState<Range>({ preset: 'all', start: '', end: '' })
  const [modal, setModal] = useState<'connect' | 'history' | 'help' | null>(null)
  const [notice, setNotice] = useState('')
  const [progress, setProgress] = useState<JobProgress | null>(null)
  const [records, setRecords] = useState<Receipt[]>([])
  const [result, setResult] = useState<Receipt | null>(null)
  const [loading, setLoading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const exclusive = useRef(false)
  const busy = Boolean(loading || progress)
  const ready = Boolean(info.platform && selected.length && isOffered(source, settings.format, info))
  const mac = info.platform === 'darwin'
  const close = () => setModal(null)
  const selectedIds = new Set(selected)
  const textOnly = source === 'local' && selected.length > 0 && library.items.every(item => !selectedIds.has(item.id) || item.textOnly)
  const noDate = source === 'local' && library.items.some(item => selectedIds.has(item.id) && item.missingDates)
  const scope: Scope = { ...settings, ids: selected, ...rangeLimits(range),
    ...(textOnly ? { media: [], ocr: false, transcribe: false } : {}) }

  useEffect(() => {
    if (!api) { setNotice('请使用桌面应用打开导出助手。'); return }
    void api.info().then(setInfo).catch(e => setNotice(message(e)))
    return api.onProgress(setProgress)
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    localStorage.setItem('theme', dark ? 'dark' : 'light')
    api?.theme(dark)
  }, [dark])
  useEffect(() => {
    if (!notice) return
    const t = window.setTimeout(() => setNotice(''), 12000)
    return () => window.clearTimeout(t)
  }, [notice])

  function edit() { setResult(null); setNotice('') }
  function change(diff: Partial<Scope>) {
    edit()
    setSettings(before => ({ ...before, ...diff }))
  }
  function switchSource(next: Source, state = info) {
    if (isOffered(next, settings.format, state)) change({ source: next })
    else {
      const first = [...LOCAL_FORMATS, ...MORE_FORMATS.map(f => f.id)].find(id => isOffered(next, id, state))
      change({ source: next, format: first || 'html', insights: false, ocr: false, articles: false })
      if (!first) setNotice('当前连接未提供可用的导出格式。')
    }
  }
  function sync(which: Source, updated: Library, selectNew = false) {
    const valid = new Set(updated.items.map(row => row.id))
    const existed = new Set(libraries[which].items.map(row => row.id))
    setLibraries(libs => ({ ...libs, [which]: updated }))
    setSelection(prev => ({
      ...prev, [which]: [...prev[which].filter(id => valid.has(id)),
        ...(selectNew ? updated.items.filter(row => !existed.has(row.id)).map(row => row.id) : [])]
    }))
    if (updated.warnings.length) setNotice(updated.warnings.slice(0, 3).join('　') +
      (updated.warnings.length > 3 ? '　共 ' + updated.warnings.length + ' 项提示' : ''))
  }
  async function perform(action: () => Promise<void>) {
    if (exclusive.current) return
    exclusive.current = true
    setLoading(true)
    edit()
    try { await action() }
    catch (e) { setNotice(message(e)) }
    finally { exclusive.current = false; setLoading(false) }
  }
  function importLocal(files?: File[]) {
    void perform(async () => {
      const updated = await api.importFiles(files)
      if (updated.items.length) switchSource('local')
      sync('local', updated, true)
    })
  }
  function linked(updated: Library) {
    const state = { ...info, connected: true, formats: updated.formats || [] }
    setInfo(state)
    switchSource('weflow', state)
    sync('weflow', updated)
  }
  function chooseDirectory() {
    void perform(async () => {
      const destination = await api.chooseDirectory()
      setInfo(prev => ({ ...prev, destination }))
    })
  }
  async function start() {
    if (!ready || exclusive.current) return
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
      if (event.key === 'Escape') { setNotice(''); setDragging(false); setResult(null) }
      if (busy || !(mac ? event.metaKey : event.ctrlKey)) return
      if (event.key.toLowerCase() === 'o') { event.preventDefault(); importLocal() }
      if (event.key === 'Enter') { event.preventDefault(); void start() }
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
      <div className="tools">
        <button className="key compact history" title="导出记录" aria-label="导出记录" onClick={() => setModal('history')}>
          <HistoryIcon size={17}/><span>导出记录</span>
        </button>
        <button className="key round" title={dark ? '浅色模式' : '深色模式'} aria-label={dark ? '浅色模式' : '深色模式'}
          onClick={() => setDark(!dark)}>{dark ? <Sun size={18}/> : <Moon size={18}/>}</button>
        <button className="key round" title="导出指南" aria-label="导出指南" onClick={() => setModal('help')}><CircleHelp size={19}/></button>
      </div>
    </header>
    <div className="workbench" inert={busy} aria-busy={busy}>
      <Sessions source={source} connected={info.connected} items={library.items} busy={busy} selected={selected}
        onSelect={ids => { edit(); setSelection(old => ({ ...old, [source]: ids })) }} onChange={switchSource}
        onAdd={() => source === 'weflow' ? setModal('connect') : importLocal()} onHelp={() => setModal('help')}
        refresh={() => void perform(async () => linked(await api.refresh()))}
        disconnect={() => void perform(async () => {
          await api.disconnect()
          setInfo(old => ({ ...old, connected: false, formats: [] }))
          sync('weflow', empty())
        })}
        remove={id => void perform(async () => sync('local', await api.remove([id])))}
        manifest={(id, clear) => void perform(async () => sync('local', await api.manifest(id, clear)))}/>
      <Settings textOnly={textOnly} noDate={noDate} scope={scope} info={info} range={range} setRange={r => { edit(); setRange(r) }} change={change}
        chooseDirectory={chooseDirectory}/>
    </div>
    <Footer scope={scope} ready={ready} start={() => void start()} progress={progress} cancel={cancel}
      cancelling={cancelling} loading={loading} result={result} dismiss={edit} showHistory={() => setModal('history')}
      openFolder={() => result && void api.reveal(result.id, 'folder').catch(e => setNotice(message(e)))}
      shortcut={(mac ? '⌘' : 'Ctrl') + ' + Enter'}/>
    {notice && <aside className="notice" role="alert">
      <CircleAlert size={18}/><span>{notice}</span>
      <button className="minor" aria-label="关闭提示" onClick={() => setNotice('')}><X size={17}/></button>
    </aside>}
    {dragging && <div className="drop-zone"><FilePlus2 size={45}/>松开以添加 JSON、JSONL 或 TXT 聊天记录</div>}
    {modal === 'connect' && <Connect info={info} connect={async (token, port) => linked(await api.connect(token, port))}
      initialPort={libraries.weflow.port} close={close}/>}
    {modal === 'history' && <History records={records} close={close}/>}
    {modal === 'help' && <Help info={info} close={close}/>}
  </div>
}

createRoot(document.getElementById('studio')!).render(<App/>)
