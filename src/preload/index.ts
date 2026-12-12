import { contextBridge, ipcRenderer } from 'electron'
import {
  IPC,
  type AiStreamEvent,
  type BookmarkNode,
  type BrowserApi,
  type ConfirmRequest,
  type FindResult,
  type PasswordOffer,
  type TabsState,
  type UiCommand
} from '@shared/types'
import { THEME_IPC } from '@shared/theme'
import { I18N_IPC, type LanguageState } from '@shared/i18n/ipc'
import { HISTORY_IPC } from '@shared/history'
import { translateApi } from './translate'
import { downloadsApi } from './downloads'
import { aiModelsApi } from './aiModels'

/** Subscribes to a main-process channel; returns the unsubscribe function. */
function listen<T>(channel: string, listener: (value: T) => void): () => void {
  const handler = (_e: Electron.IpcRendererEvent, value: T): void => listener(value)
  ipcRenderer.on(channel, handler)
  return () => ipcRenderer.removeListener(channel, handler)
}

let nextAskId = 0

const api: BrowserApi = {
  i18n: {
    get: () => ipcRenderer.invoke(I18N_IPC.get),
    set: (language) => ipcRenderer.invoke(I18N_IPC.set, language),
    onChange: (listener) => listen<LanguageState>(I18N_IPC.changed, listener)
  },
  theme: {
    get: () => ipcRenderer.invoke(THEME_IPC.get),
    select: (base) => ipcRenderer.invoke(THEME_IPC.select, base),
    setColor: (base, key, color) => ipcRenderer.invoke(THEME_IPC.color, base, key, color),
    reset: (base) => ipcRenderer.invoke(THEME_IPC.reset, base),
    onChange: (listener) => listen(THEME_IPC.changed, listener)
  },
  tabs: {
    create: (url) => ipcRenderer.invoke(IPC.tabsCreate, url),
    close: (id) => ipcRenderer.invoke(IPC.tabsClose, id),
    activate: (id) => ipcRenderer.invoke(IPC.tabsActivate, id),
    navigate: (id, input) => ipcRenderer.invoke(IPC.tabsNavigate, id, input),
    back: (id) => ipcRenderer.invoke(IPC.tabsBack, id),
    forward: (id) => ipcRenderer.invoke(IPC.tabsForward, id),
    reload: (id) => ipcRenderer.invoke(IPC.tabsReload, id),
    getState: () => ipcRenderer.invoke(IPC.tabsGetState),
    thumbnails: () => ipcRenderer.invoke(IPC.tabsThumbnails),
    setOverviewLayout: (cells) => ipcRenderer.send(IPC.tabsOverviewLayout, cells),
    onOverviewFocus: (listener) => listen<number>(IPC.tabsOverviewFocus, listener),
    onState: (listener) => {
      const handler = (_e: Electron.IpcRendererEvent, state: TabsState): void => listener(state)
      ipcRenderer.on(IPC.tabsState, handler)
      return () => ipcRenderer.removeListener(IPC.tabsState, handler)
    },
    showMenu: (id, x, y) => ipcRenderer.invoke(IPC.tabsMenu, id, x, y)
  },
  bookmarks: {
    list: () => ipcRenderer.invoke(IPC.bookmarksList),
    toggle: (tabId) => ipcRenderer.invoke(IPC.bookmarksToggle, tabId),
    rename: (id, title) => ipcRenderer.invoke(IPC.bookmarksRename, id, title),
    remove: (id) => ipcRenderer.invoke(IPC.bookmarksRemove, id),
    createFolder: (title, beforeId) => ipcRenderer.invoke(IPC.bookmarksCreateFolder, title, beforeId),
    move: (id, folderId, beforeId) => ipcRenderer.invoke(IPC.bookmarksMove, id, folderId, beforeId),
    showMenu: (id, x, y) => ipcRenderer.invoke(IPC.bookmarksMenu, id, x, y),
    onChange: (listener) => listen<BookmarkNode[]>(IPC.bookmarksChanged, listener)
  },
  layout: {
    setContentBounds: (bounds) => ipcRenderer.send(IPC.layoutSetBounds, bounds),
    pageSnapshot: () => ipcRenderer.invoke(IPC.layoutPageSnapshot)
  },
  ai: {
    getPageContext: () => ipcRenderer.invoke(IPC.aiPageContext),
    agents: () => ipcRenderer.invoke(IPC.aiAgents),
    ask: (question, options) => new Promise((resolve, reject) => {
      const requestId = ++nextAskId
      // An invoke reply can arrive before previously sent events. Settle from the stream instead.
      const stop = listen<AiStreamEvent>(IPC.aiEvent, (event) => {
        if (event.type !== 'complete' || event.requestId !== requestId) return
        stop()
        if ('error' in event) reject(new Error(event.error))
        else resolve(event.result)
      })
      void ipcRenderer.invoke(IPC.aiAsk, requestId, question, options).catch((error) => {
        stop()
        reject(error)
      })
    }),
    onEvent: (listener) => listen<AiStreamEvent>(IPC.aiEvent, (event) => {
      if (event.type !== 'complete') listener(event)
    }),
    stop: () => ipcRenderer.invoke(IPC.aiStop),
    reset: () => ipcRenderer.invoke(IPC.aiReset),
    takeOver: () => ipcRenderer.invoke(IPC.aiTakeOver),
    onConfirm: (listener) => listen<ConfirmRequest>(IPC.aiConfirm, listener),
    onConfirmDone: (listener) => listen<string>(IPC.aiConfirmDone, listener),
    answerConfirm: (id, answer) => ipcRenderer.invoke(IPC.aiConfirmAnswer, id, answer)
  },
  find: {
    start: (text, forward, newSearch) => ipcRenderer.send(IPC.findStart, text, forward, newSearch),
    stop: (focusPage) => ipcRenderer.send(IPC.findStop, focusPage),
    onResult: (listener) => listen<FindResult>(IPC.findResult, listener)
  },
  history: {
    query: (query) => ipcRenderer.invoke(HISTORY_IPC.query, query),
    open: (url, mode) => ipcRenderer.invoke(HISTORY_IPC.open, url, mode),
    remove: (ids) => ipcRenderer.invoke(HISTORY_IPC.remove, ids),
    removeRange: (from, to) => ipcRenderer.invoke(HISTORY_IPC.removeRange, from, to),
    clear: () => ipcRenderer.invoke(HISTORY_IPC.clear),
    onChange: (listener) => listen<void>(HISTORY_IPC.changed, () => listener())
  },
  onCommand: (listener) => listen<UiCommand>(IPC.uiCommand, listener),
  passwords: {
    list: () => ipcRenderer.invoke(IPC.pwList),
    reveal: (id) => ipcRenderer.invoke(IPC.pwReveal, id),
    copy: (id) => ipcRenderer.invoke(IPC.pwCopy, id),
    remove: (id) => ipcRenderer.invoke(IPC.pwRemove, id),
    removeNeverSave: (origin) => ipcRenderer.invoke(IPC.pwRemoveNeverSave, origin),
    answerOffer: (id, answer) => ipcRenderer.invoke(IPC.pwAnswerOffer, id, answer),
    onOffer: (listener) => listen<PasswordOffer>(IPC.pwOffer, listener),
    onChanged: (listener) => listen<void>(IPC.pwChanged, listener)
  },
  commands: {
    list: () => ipcRenderer.invoke(IPC.commandsList),
    save: (commands) => ipcRenderer.invoke(IPC.commandsSave, commands)
  },
  capture: {
    showMenu: (x, y) => ipcRenderer.invoke(IPC.captureMenu, x, y),
    onStarted: (listener) => listen<void>(IPC.captureStarted, () => listener()),
    save: (id) => ipcRenderer.invoke(IPC.captureSave, id),
    copy: (id) => ipcRenderer.invoke(IPC.captureCopy, id),
    discard: (id) => ipcRenderer.invoke(IPC.captureDiscard, id),
    reveal: (path) => ipcRenderer.invoke(IPC.captureReveal, path),
    attachToAi: (id) => ipcRenderer.invoke(IPC.captureAttachToAi, id),
    discardAttachment: (id) => ipcRenderer.invoke(IPC.captureDiscardAttachment, id)
  },
  downloads: downloadsApi,
  aiModels: aiModelsApi
}

contextBridge.exposeInMainWorld('browser', api)
contextBridge.exposeInMainWorld('translate', translateApi)
