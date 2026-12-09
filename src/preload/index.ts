import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type AiEvent, type BrowserApi, type TabsState } from '@shared/types'

const api: BrowserApi = {
  tabs: {
    create: (url) => ipcRenderer.invoke(IPC.tabsCreate, url),
    close: (id) => ipcRenderer.invoke(IPC.tabsClose, id),
    activate: (id) => ipcRenderer.invoke(IPC.tabsActivate, id),
    navigate: (id, input) => ipcRenderer.invoke(IPC.tabsNavigate, id, input),
    back: (id) => ipcRenderer.invoke(IPC.tabsBack, id),
    forward: (id) => ipcRenderer.invoke(IPC.tabsForward, id),
    reload: (id) => ipcRenderer.invoke(IPC.tabsReload, id),
    getState: () => ipcRenderer.invoke(IPC.tabsGetState),
    onState: (listener) => {
      const handler = (_e: Electron.IpcRendererEvent, state: TabsState): void => listener(state)
      ipcRenderer.on(IPC.tabsState, handler)
      return () => ipcRenderer.removeListener(IPC.tabsState, handler)
    }
  },
  layout: {
    setContentBounds: (bounds) => ipcRenderer.send(IPC.layoutSetBounds, bounds)
  },
  ai: {
    getPageContext: () => ipcRenderer.invoke(IPC.aiPageContext),
    agents: () => ipcRenderer.invoke(IPC.aiAgents),
    ask: (question, options) => ipcRenderer.invoke(IPC.aiAsk, question, options),
    onEvent: (listener) => {
      const handler = (_e: Electron.IpcRendererEvent, event: AiEvent): void => listener(event)
      ipcRenderer.on(IPC.aiEvent, handler)
      return () => ipcRenderer.removeListener(IPC.aiEvent, handler)
    },
    stop: () => ipcRenderer.invoke(IPC.aiStop),
    reset: () => ipcRenderer.invoke(IPC.aiReset)
  },
  capture: {
    showMenu: (x, y) => ipcRenderer.invoke(IPC.captureMenu, x, y),
    save: (id) => ipcRenderer.invoke(IPC.captureSave, id),
    copy: (id) => ipcRenderer.invoke(IPC.captureCopy, id),
    discard: (id) => ipcRenderer.invoke(IPC.captureDiscard, id),
    reveal: (path) => ipcRenderer.invoke(IPC.captureReveal, path)
  }
}

contextBridge.exposeInMainWorld('browser', api)
