import { ipcRenderer } from 'electron'
import { TRANSLATE_IPC, type TranslateApi, type TranslatePrefs, type TranslateTabState } from '@shared/translate'

function listen<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_e: Electron.IpcRendererEvent, value: T): void => listener(value)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

/** Page translation, exposed to the UI window as `window.translate`. */
export const translateApi: TranslateApi = {
  state: (tabId) => ipcRenderer.invoke(TRANSLATE_IPC.state, tabId),
  onState: (listener) => listen<TranslateTabState>(TRANSLATE_IPC.stateChanged, listener),
  prefs: () => ipcRenderer.invoke(TRANSLATE_IPC.prefs),
  onPrefs: (listener) => listen<TranslatePrefs>(TRANSLATE_IPC.prefsChanged, listener),
  start: (tabId) => ipcRenderer.invoke(TRANSLATE_IPC.start, tabId),
  cancel: (tabId) => ipcRenderer.invoke(TRANSLATE_IPC.cancel, tabId),
  restore: (tabId) => ipcRenderer.invoke(TRANSLATE_IPC.restore, tabId),
  showMenu: (tabId, x, y) => ipcRenderer.invoke(TRANSLATE_IPC.menu, tabId, x, y),
  setAgent: (agent) => ipcRenderer.send(TRANSLATE_IPC.setAgent, agent)
}
