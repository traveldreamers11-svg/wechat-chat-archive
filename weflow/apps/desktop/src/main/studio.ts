import { app, BrowserWindow, dialog, ipcMain, nativeTheme, screen, shell } from 'electron'
import { existsSync } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import type { Info, Scope } from '../shared/studio.ts'
import { ExportSession } from './studio/jobs.ts'
import { LocalLibrary, workerCommand } from './studio/worker.ts'

const title = '聊天导出助手'
const root = resolve(__dirname, '../../../../..')
const win = process.platform === 'win32', mac = process.platform === 'darwin'
const resources = app.isPackaged ? process.resourcesPath : join(root, 'weflow/apps/desktop/resources/studio')
app.setName(title)
const testProfile = !app.isPackaged && app.commandLine.getSwitchValue('user-data-dir')
app.setPath('userData', testProfile ? resolve(testProfile) : join(app.getPath('appData'), 'ChatExportStudio'))
if (win) app.setAppUserModelId('com.chatarchivestudio.desktop')
nativeTheme.themeSource = 'light'

function friendly(error: unknown) {
  if (error instanceof Error && error.name === 'AbortError') return '导出已取消。'
  if (error instanceof Error && /[\u3400-\u9fff]/u.test(error.message) && !('code' in error)) return error.message
  const code = (error as NodeJS.ErrnoException)?.code
  if (code === 'ENOENT') return '文件或文件夹已移动，请重新选择。'
  if (code === 'EACCES' || code === 'EPERM') return '没有读写权限，请更换文件夹或检查文件是否正被其他程序占用。'
  if (code === 'ENOSPC') return '保存位置空间不足，请更换文件夹。'
  if (code === 'EEXIST') return '同名文件已存在，请检查导出目录。'
  return '操作未完成，请检查文件或本机微信状态后重试。'
}

async function openWindow() {
  const display = screen.getPrimaryDisplay().workAreaSize
  const studio = new BrowserWindow({
    width: Math.min(1220, display.width), height: Math.min(836, display.height),
    minWidth: 380, minHeight: 540, title, show: false, backgroundColor: '#f1f3f5',
    icon: join(resources, win ? 'logo.ico' : 'logo.png'), autoHideMenuBar: true,
    titleBarStyle: mac ? 'hiddenInset' : win ? 'hidden' : 'default',
    ...(win ? { titleBarOverlay: { color: '#eff2f500', symbolColor: '#42545d', height: 42 } } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/studio.js'), contextIsolation: true, sandbox: true,
      nodeIntegration: false, webSecurity: true, devTools: !app.isPackaged,
      ...(!app.isPackaged && process.env.STUDIO_TEST_HIDDEN === '1' ?
        { backgroundThrottling: false, offscreen: true } : {})
    }
  })
  const web = studio.webContents
  web.setWindowOpenHandler(() => ({ action: 'deny' }))
  web.on('will-navigate', event => event.preventDefault())
  web.session.setPermissionRequestHandler((_web, _permission, callback) => callback(false))
  web.session.setPermissionCheckHandler(() => false)
  const local = new LocalLibrary(workerCommand(resources, app.isPackaged ? undefined : root))
  const session = new ExportSession(local, join(app.getPath('documents'), '聊天导出'), win,
    join(app.getPath('userData'), 'native-catalog'))
  const channels: string[] = []
  let pending = false, closeAfter = false, asking = false

  function route<T extends unknown[], R>(key: string, fn: (...args: T) => Promise<R> | R, concurrent = false) {
    const name = 'studio:' + key
    channels.push(name)
    ipcMain.handle(name, async (event, ...args) => {
      if (event.sender !== web || event.senderFrame !== web.mainFrame) return { error: '窗口不可用。' }
      if (!concurrent && pending) return { error: '请等待当前操作完成。' }
      if (!concurrent) pending = true
      try { return { value: await fn(...args as T) } }
      catch (error) { return { error: friendly(error) } }
      finally {
        if (!concurrent) pending = false
        if (closeAfter && !session.job && !studio.isDestroyed()) studio.close()
      }
    })
  }

  route('info', (): Info => ({
    platform: process.platform, destination: session.destination, canLaunch: false,
    ocr: session.supportsOcr, connected: false, formats: ['html', 'xlsx', 'txt', 'json', 'csv', 'markdown'],
    version: app.isPackaged ? app.getVersion() : '1.2.0 独立直读版'
  }), true)
  route('theme', (dark: boolean) => {
    nativeTheme.themeSource = dark ? 'dark' : 'light'
    if (win) studio.setTitleBarOverlay({ color: '#eff2f500', symbolColor: dark ? '#dce9f0' : '#42545d', height: 42 })
  }, true)
  route('native-library', () => session.readNative())
  route('native-cached', () => session.readNativeCached())
  const filters = [{ name: '聊天记录', extensions: ['json', 'jsonl', 'txt'] }]
  route('import', async (paths?: string[]) => {
    if (paths === undefined) {
      const selection = await dialog.showOpenDialog(studio, { title: '添加聊天记录文件', filters,
        properties: ['openFile', 'multiSelections'] })
      if (selection.canceled) return local.list()
      paths = selection.filePaths
    }
    return local.add(paths)
  })
  route('manifest', async (id: string, clear: boolean) => {
    if (clear) return local.manifest(id, false)
    const selection = await dialog.showOpenDialog(studio, { title: '选择 media-manifest.json',
      filters: [{ name: '附件清单', extensions: ['json'] }], properties: ['openFile'] })
    if (selection.canceled) return local.list()
    return local.manifest(id, selection.filePaths[0])
  })
  route('remove', (ids: string[]) => {
    for (const id of ids) local.files.delete(id)
    return local.list()
  })
  route('directory', async () => {
    const selection = await dialog.showOpenDialog(studio, { title: '选择保存位置', properties: ['openDirectory', 'createDirectory'],
      defaultPath: existsSync(session.destination) ? session.destination : app.getPath('documents') })
    if (!selection.canceled) session.destination = await realpath(selection.filePaths[0])
    return session.destination
  })
  route('export', (scope: Scope) => session.run(scope, data => {
    if (!web.isDestroyed()) web.send('studio:progress', data)
  }))
  route('cancel', () => session.job?.abort(), true)
  route('reveal', async (id: string, target: 'folder' | 'file') => {
    const record = session.receipts.get(id)
    if (!record) throw Error('请在保存位置查看历史归档。')
    const path = target === 'file' && record.main ? join(record.folder, record.main) : record.folder
    const resolved = await realpath(path)
    const suffix = relative(await realpath(record.folder), resolved)
    if (suffix.split(sep).includes('..') || resolved !== path ||
        (target === 'file' && !(await stat(resolved)).isFile())) throw Error('结果位置已更改，请在文件夹中查看。')
    if (await shell.openPath(resolved)) throw Error('未能打开结果，请在文件夹中查看。')
  }, true)
  studio.on('close', event => {
    if (!session.job) return
    event.preventDefault()
    if (asking || closeAfter) return
    asking = true
    void dialog.showMessageBox(studio, { type: 'question', title: '正在导出', message: '要停止正在进行的导出并退出吗？',
      buttons: ['继续导出', '停止并退出'], defaultId: 0, cancelId: 0 }).then(({ response }) => {
      asking = false
      if (response === 1) {
        closeAfter = true
        if (session.job) session.job.abort()
        else studio.close()
      }
    })
  })
  studio.on('closed', () => { for (const name of channels) ipcMain.removeHandler(name) })
  if (app.isPackaged || process.env.STUDIO_TEST_HIDDEN !== '1') studio.once('ready-to-show', () => studio.show())
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    await studio.loadURL(process.env.ELECTRON_RENDERER_URL + '/studio.html')
  } else await studio.loadFile(join(__dirname, '../renderer/studio.html'))
}

app.whenReady().then(openWindow).catch(error => { dialog.showErrorBox(title, friendly(error)); app.quit() })
app.on('window-all-closed', () => { if (!mac) app.quit() })
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) void openWindow() })
