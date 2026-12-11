import { ipcRenderer } from 'electron'
import { DOWNLOAD_IPC, type DownloadEntry, type DownloadsApi } from '@shared/downloads'

/** `window.browser.downloads`: entries are addressed by id; the UI never passes a path. */
export const downloadsApi: DownloadsApi = {
  list: () => ipcRenderer.invoke(DOWNLOAD_IPC.list),
  open: (id) => ipcRenderer.invoke(DOWNLOAD_IPC.open, id),
  reveal: (id) => ipcRenderer.invoke(DOWNLOAD_IPC.reveal, id),
  cancel: (id) => ipcRenderer.invoke(DOWNLOAD_IPC.cancel, id),
  retry: (id) => ipcRenderer.invoke(DOWNLOAD_IPC.retry, id),
  remove: (id) => ipcRenderer.invoke(DOWNLOAD_IPC.remove, id),
  clear: () => ipcRenderer.invoke(DOWNLOAD_IPC.clear),
  onChanged: (listener) => {
    const handler = (_e: Electron.IpcRendererEvent, entries: DownloadEntry[]): void => listener(entries)
    ipcRenderer.on(DOWNLOAD_IPC.changed, handler)
    return () => ipcRenderer.removeListener(DOWNLOAD_IPC.changed, handler)
  }
}
