import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { JobProgress, StudioBridge } from '../shared/studio'

async function invoke<T>(key: string, ...args: unknown[]): Promise<T> {
  const { error, value } = await ipcRenderer.invoke('studio:' + key, ...args)
  if (error) throw Error(error)
  return value
}

const bridge: StudioBridge = {
  info: () => invoke('info'),
  theme: dark => { void invoke('theme', dark) },
  connect: (token, port) => invoke('connect', token, port),
  diagnose: (port, quick) => invoke('diagnose', port, quick),
  restorePackage: () => invoke('restore-package'),
  saveDiagnostics: () => invoke('save-diagnostics'),
  refresh: () => invoke('refresh'),
  disconnect: () => invoke('disconnect'),
  openWeFlow: () => invoke('weflow'),
  help: () => invoke('help'),
  importFiles: files => invoke('import', files?.map(file => webUtils.getPathForFile(file)).filter(Boolean)),
  manifest: (id, clear) => invoke('manifest', id, clear),
  remove: ids => invoke('remove', ids),
  chooseDirectory: () => invoke('directory'),
  export: scope => invoke('export', scope),
  cancel: () => invoke('cancel'),
  reveal: (id, target) => invoke('reveal', id, target),
  onProgress(listener) {
    const handle = (_event: Electron.IpcRendererEvent, data: JobProgress) => listener(data)
    ipcRenderer.on('studio:progress', handle)
    return () => ipcRenderer.removeListener('studio:progress', handle)
  }
}

contextBridge.exposeInMainWorld('studio', bridge)
