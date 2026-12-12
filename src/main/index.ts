import { join } from 'node:path'
import { app, BrowserWindow, dialog, Menu, nativeTheme, session, shell, type MenuItemConstructorOptions, type WebContents } from 'electron'
import {
  IPC,
  MAX_ASK_TABS,
  isBookmarkFolder,
  type AiStreamEvent,
  type AskOptions,
  type BookmarkMenuAction,
  type Bounds,
  type CaptureMode,
  type CapturePreview,
  type ConfirmAnswer,
  type PageContext
} from '@shared/types'
import { MAX_TABS_TEXT, TabManager } from './tabs'
import { createAiProvider, listAgents, type AiProvider } from './ai'
import { Automation } from './automation'
import { registerThemeIpc } from './theme'
import { registerModelIpc } from './ai/models'
import { loadDevEnv, loadSettings } from './settings'
import { buildAppMenu } from './menu'
import { registerPasswordIpc, setPasswordAutofillBlocked } from './passwords'
import { registerCommandsIpc } from './commands'
import { flushDownloads, registerDownloads } from './downloads'
import { capturePage, copyCapture, saveCapture, type Capture } from './capture'
import { guardUiWindow, handle, installPermissionHandlers, installSecurityGuards, on, setTabResolver } from './security'
import { clearIncognitoSession, createIncognitoSession, isIncognito } from './incognito'
import { BookmarkStore, readJson, writeJson } from './bookmarks'
import { flushHistory, getHistory, registerHistoryIpc } from './history'
import { attachImage, clearAttachments, discardAttachment, imageNote, takeAttachments } from './ai/attachments'
import { PageTranslator, registerTranslateIpc } from './translate'
import { exitMacAfterCleanup } from './shutdown'
import { onLanguageChange, registerI18nIpc, t } from './i18n'

loadDevEnv()
installSecurityGuards()

const windowTabs = new Map<number, TabManager>()
const tabsFor = (sender?: WebContents): TabManager | undefined => sender && windowTabs.get(sender.id)
let regularWindow: BrowserWindow | null = null
let automation: Automation | null = null
let ai: AiProvider | null = null
/** Set while a question's tabs are being read; calling it abandons that question. */
let cancelGather: (() => void) | null = null
let bookmarks: BookmarkStore | null = null
let translator: PageTranslator | null = null
let exiting = false
const privateCleanups = new Set<Promise<void>>()

/** Pinned tabs' URLs, restored when the app starts. */
const pinnedTabsPath = (): string => join(app.getPath('userData'), 'pinned-tabs.json')

function createWindow(privateWindow = false): void {
  if (exiting) return
  if (!privateWindow && regularWindow) return regularWindow.focus()
  const isolated = privateWindow ? createIncognitoSession() : undefined
  const clearPermissions = isolated && installPermissionHandlers(isolated)
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 640,
    minHeight: 400,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#222530' : '#eef0f3',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 14, y: 14 },
    webPreferences: {
      session: isolated,
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })
  guardUiWindow(win)

  // Pages are torn down while the window closes; that must not read as "the user unpinned them".
  let closing = false
  win.on('close', () => (closing = true))
  const tabs = new TabManager(
    win,
    (state) => win.webContents.send(IPC.tabsState, state),
    (urls) => {
      if (closing) return
      try {
        writeJson(pinnedTabsPath(), urls)
      } catch (err) {
        console.warn('[tabs] could not save pinned tabs:', err)
      }
    }
  )
  const senderId = win.webContents.id
  windowTabs.set(senderId, tabs)
  tabs.on('added', (id) => {
    const wc = tabs.webContentsOf(id)
    if (wc) getHistory().track(wc)
  })
  tabs.on('overviewFocus', (id) => {
    if (!win.isDestroyed()) win.webContents.send(IPC.tabsOverviewFocus, id)
  })
  tabs.on('found', (id, result) => {
    if (id === tabs.activeTabId && !win.isDestroyed()) {
      win.webContents.send(IPC.findResult, {
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches
      })
    }
  })
  if (!privateWindow) {
    regularWindow = win
    translator = new PageTranslator(tabs, win)
    automation = new Automation(tabs, () => (win.isDestroyed() ? null : win.webContents))
    if (loadSettings().automation.exposeEndpoint) {
      void automation.publish()
        .then((endpoint) => console.log(`[automation] CDP endpoint: ${endpoint}`))
        .catch((err) => { if (!win.isDestroyed()) console.warn('[automation] could not publish endpoint:', err) })
    }
  }

  win.once('ready-to-show', () => win.show())
  win.webContents.once('did-finish-load', () => {
    if (tabs.getState().tabs.length > 0) return
    // Only the regular window restores saved pins.
    if (!privateWindow) {
      const saved = readJson<unknown>(pinnedTabsPath(), [])
      const urls = Array.isArray(saved) ? saved.filter((u): u is string => typeof u === 'string') : []
      for (const url of urls) tabs.create(url || undefined, undefined, { pinned: true, activate: false })
    }
    tabs.create()
  })
  win.on('closed', () => {
    windowTabs.delete(senderId)
    tabs.dispose()
    if (isolated) {
      clearPermissions?.()
      const cleanup = clearIncognitoSession(isolated).catch((err) => {
        console.warn('[incognito] session cleanup failed:', err)
      })
      // The partition is memory-only. Wait briefly on quit to let its network
      // cleanup finish, but there is no persistent site data to flush.
      privateCleanups.add(cleanup)
      void cleanup.then(() => privateCleanups.delete(cleanup))
      return
    }
    regularWindow = null
    cancelGather?.()
    clearAttachments()
    ai?.dispose()
    ai = null
    automation?.stop()
    automation = null
    translator?.dispose()
    translator = null
  })

  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

function registerIpc(): void {
  registerCommandsIpc()
  registerTranslateIpc((sender) => sender === regularWindow?.webContents ? translator : null)
  handle(IPC.tabsCreate, (e, url?: string) => tabsFor(e.sender)?.create(url))
  handle(IPC.tabsClose, (e, id: number) => {
    const tabs = tabsFor(e.sender)
    // Pinned tabs are closed only from the tab menu (unpin first), so a stray click can't lose them.
    if (tabs?.isPinned(id)) return
    // Like Chrome (and Cmd+W in menu.ts), closing the last tab closes the window.
    const state = tabs?.getState()
    if (state && state.tabs.length <= 1 && state.tabs.some((t) => t.id === id)) {
      BrowserWindow.fromWebContents(e.sender)?.close()
      return
    }
    tabs?.close(id)
  })
  handle(IPC.tabsActivate, (e, id: number) => tabsFor(e.sender)?.activate(id))
  handle(IPC.tabsNavigate, (e, id: number, input: string) => tabsFor(e.sender)?.navigate(id, input))
  handle(IPC.tabsBack, (e, id: number) => tabsFor(e.sender)?.back(id))
  handle(IPC.tabsForward, (e, id: number) => tabsFor(e.sender)?.forward(id))
  handle(IPC.tabsReload, (e, id: number) => tabsFor(e.sender)?.reload(id))
  handle(IPC.tabsGetState, (e) => tabsFor(e.sender)?.getState() ?? { tabs: [], activeId: null })
  handle(IPC.tabsThumbnails, (e) => tabsFor(e.sender)?.thumbnails() ?? [])
  on(IPC.tabsOverviewLayout, (e, cells: unknown) => tabsFor(e.sender)?.setOverview(cells))
  handle(IPC.tabsMenu, (e, id: number, x: number, y: number) => showTabMenu(e.sender, id, x, y))
  handle(IPC.bookmarksList, () => bookmarks?.list() ?? [])
  handle(IPC.bookmarksToggle, (e, tabId: number) => toggleBookmark(tabsFor(e.sender), tabId))
  handle(IPC.bookmarksRename, (_e, id: string, title: string) => bookmarks?.rename(id, title))
  handle(IPC.bookmarksRemove, (_e, id: string) => bookmarks?.remove(id))
  handle(IPC.bookmarksCreateFolder, (_e, title: unknown, beforeId: unknown) =>
    bookmarks && typeof title === 'string' ? bookmarks.createFolder(title, optionalId(beforeId)) : null
  )
  handle(IPC.bookmarksMove, (_e, id: unknown, folderId: unknown, beforeId: unknown) => {
    if (typeof id === 'string') bookmarks?.move(id, optionalId(folderId), optionalId(beforeId))
  })
  handle(IPC.bookmarksMenu, (e, id: unknown, x: number, y: number) =>
    showBookmarkMenu(e.sender, optionalId(id), Number(x) || 0, Number(y) || 0)
  )
  handle(IPC.layoutPageSnapshot, (e) => activePageSnapshot(tabsFor(e.sender)))
  on(IPC.layoutSetBounds, (e, bounds: Bounds) => tabsFor(e.sender)?.setBounds(bounds))
  handle(IPC.aiPageContext, (e) => tabsFor(e.sender)?.getActivePageContext() ?? null)
  handle(IPC.aiAgents, (e) => isIncognito(e.sender) ? [] : listAgents())
  handle(IPC.aiAsk, async (e, requestId: number, question: string, options: AskOptions = {}) => {
    if (isIncognito(e.sender)) throw new Error(t('error.aiIncognito'))
    const emit = (event: AiStreamEvent): void => {
      if (!e.sender.isDestroyed()) e.sender.send(IPC.aiEvent, event)
    }
    const tabs = tabsFor(e.sender)
    ai ??= createAiProvider({
      mcp: async (agent) => {
        if (!automation) throw new Error(t('error.noBrowserWindow'))
        return automation.browserMcp(agent)
      },
      setBusy: (agent, busy) => automation?.setBusy(agent, busy),
      reviewTool: async (agent, tool, input, options) =>
        automation ? automation.reviewTool(agent, tool, input, options) : { allow: false, reason: '브라우저 창이 없습니다.' } // i18n-ignore: told to the agent
    })
    // Attachments are consumed here, sent or not: the chat keeps only their thumbnails.
    const images = options.attachments?.length ? takeAttachments(options.attachments) : []
    const activeId = tabs?.activeTabId ?? null
    const ids: number[] = []
    if (options.includePage !== false && activeId !== null) ids.push(activeId)
    // Ids come from the renderer: take integers only; unknown ids are dropped by getPageContext.
    const extra = Array.isArray(options.tabIds) ? options.tabIds.filter((id) => Number.isInteger(id)) : []
    for (const id of extra) if (!ids.includes(id)) ids.push(id)
    const chosen = ids.slice(0, MAX_ASK_TABS)
    const budget = Math.floor(MAX_TABS_TEXT / Math.max(chosen.length, 1))
    // Reading the tabs comes before the agent has anything to stop, so ■/Esc (and 새 대화) cancel it here.
    const cancelled = new Promise<'cancelled'>((resolve) => {
      cancelGather = () => resolve('cancelled')
    })
    const gathered = await Promise.race([
      Promise.all(chosen.map((id) => tabs?.getPageContext(id, budget))),
      cancelled
    ]).finally(() => {
      cancelGather = null
    })
    if (gathered === 'cancelled') {
      emit({ type: 'complete', requestId, result: { stopped: true } })
      return
    }
    const pages = gathered.filter((p): p is PageContext => !!p)
    // The selection belongs to the tab the user is looking at; leftovers in other tabs would confuse.
    for (const p of pages) if (p.tabId !== activeId) delete p.selection
    // The agent may move freely among the sites of the user's open tabs and the ones the question
    // names; any other site waits for the user (src/main/safety).
    const agentId = options.agent ?? loadSettings().ai.defaultAgent
    automation?.safety.setScope(agentId, tabs?.getState().tabs.map((t) => t.url) ?? [], question)
    try {
      const result = await ai.ask({
        question: images.length ? `${imageNote(images.length)}\n\n${question}` : question,
        agent: options.agent,
        pages,
        activeTabId: activeId,
        images,
        onEvent: emit
      })
      emit({ type: 'complete', requestId, result })
    } catch (error) {
      emit({ type: 'complete', requestId, error: error instanceof Error ? error.message : String(error) })
    }
  })
  handle(IPC.aiStop, (e) => {
    if (isIncognito(e.sender)) return
    cancelGather?.()
    // A pending confirmation is refused with the answer: the agent is told no, not left hanging.
    automation?.safety.cancel('사용자가 답변을 중단했습니다.') // i18n-ignore: told to the agent
    ai?.stop()
  })
  // 멈추기: unlike ■ (which lets the agent wind down and keep its browser connection), the agent
  // loses the tabs first, at once, and gets them back only with the next question.
  handle(IPC.aiTakeOver, (e) => {
    if (isIncognito(e.sender)) return
    cancelGather?.()
    automation?.takeOver()
    ai?.stop()
  })
  handle(IPC.aiConfirmAnswer, (e, id: string, answer: ConfirmAnswer) => {
    if (isIncognito(e.sender)) return
    if (typeof id !== 'string' || !answer || typeof answer !== 'object') return
    const reason = !answer.allow && typeof answer.reason === 'string' ? answer.reason.slice(0, 1000) : undefined
    automation?.safety.answer(id, answer.allow === true ? { allow: true } : { allow: false, reason })
  })
  handle(IPC.aiReset, (e) => {
    if (isIncognito(e.sender)) return
    cancelGather?.()
    clearAttachments()
    automation?.safety.cancel('새 대화를 시작했습니다.') // i18n-ignore: told to the agent
    automation?.safety.forgetSites()
    ai?.reset()
  })
  on(IPC.findStart, (e, text: string, forward: boolean, newSearch: boolean) => {
    const tabs = tabsFor(e.sender)
    const id = tabs?.activeTabId
    if (id != null) tabs?.find(id, text, forward, newSearch)
  })
  on(IPC.findStop, (e, focusPage: boolean) => {
    const tabs = tabsFor(e.sender)
    const id = tabs?.activeTabId
    if (id == null) return
    tabs?.stopFind(id)
    if (focusPage) tabs?.webContentsOf(id)?.focus()
  })
  handle(IPC.captureMenu, (e, x: number, y: number) => showCaptureMenu(e.sender, x, y))
  handle(IPC.captureSave, async (e, id: number) => {
    const path = await saveCapture(BrowserWindow.fromWebContents(e.sender), pendingCapture(e.sender, id))
    if (path && !e.sender.isDestroyed()) captureState(e.sender).savedPaths.add(path)
    return path
  })
  handle(IPC.captureCopy, (e, id: number) => copyCapture(pendingCapture(e.sender, id)))
  handle(IPC.captureDiscard, (e, id: number) => void captureState(e.sender).captures.delete(id))
  // Only files this session saved, so the UI can't be used to probe arbitrary paths.
  handle(IPC.captureReveal, (e, path: string) => {
    if (captureState(e.sender).savedPaths.has(path)) shell.showItemInFolder(path)
  })
  // The preview's capture moves to the AI attachments (by id; the renderer never passes paths or bytes).
  handle(IPC.captureAttachToAi, (e, id: number) => {
    if (isIncognito(e.sender)) throw new Error(t('error.aiIncognito'))
    const attachment = attachImage(pendingCapture(e.sender, id).png)
    captureState(e.sender).captures.delete(id)
    return attachment
  })
  handle(IPC.captureDiscardAttachment, (e, id: number) => {
    if (!isIncognito(e.sender)) discardAttachment(Number(id))
  })
}

/** Adds the tab's page to the bookmarks, or removes it (star button, Cmd+D). */
function toggleBookmark(tabs: TabManager | undefined, tabId: number): void {
  const tab = tabs?.getState().tabs.find((t) => t.id === tabId)
  if (!tab || tab.isNewTab || !tab.url) return
  const contents = tabs?.webContentsOf(tabId)
  const favicon = contents && !isIncognito(contents) ? tab.favicon : undefined
  bookmarks?.toggle({ url: tab.url, title: tab.title, favicon })
}

/** Native so it is drawn above the page view, like the capture menu. */
function showTabMenu(sender: Electron.WebContents, id: number, x: number, y: number): Promise<void> {
  const win = BrowserWindow.fromWebContents(sender)
  const tabs = tabsFor(sender)
  const tab = tabs?.getState().tabs.find((t) => t.id === id)
  if (!win || !tabs || !tab) return Promise.resolve()
  const manager = tabs
  return new Promise((resolve) => {
    Menu.buildFromTemplate([
      { label: tab.pinned ? t('tabMenu.unpin') : t('tabMenu.pin'), click: () => manager.setPinned(id, !tab.pinned) },
      { type: 'separator' },
      {
        label: t('tabMenu.close'),
        // Unpin first: pinned tabs don't close by accident.
        enabled: !tab.pinned,
        click: () => {
          if (manager.getState().tabs.length <= 1) win.close()
          else manager.close(id)
        }
      }
    ]).popup({ window: win, x: Math.round(x), y: Math.round(y), callback: () => resolve() })
  })
}

function optionalId(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

/**
 * The active page as a JPEG, so the UI can show it while the page view is moved away for HTML
 * that has to sit where the page is (folder menus). Null for no page or a failed capture.
 */
async function activePageSnapshot(tabs: TabManager | undefined): Promise<Uint8Array | null> {
  const id = tabs?.activeTabId
  const wc = id != null ? tabs?.webContentsOf(id) : undefined
  if (!wc || wc.isDestroyed()) return null
  try {
    const image = await Promise.race([
      wc.capturePage(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 500))
    ])
    return image && !image.isEmpty() ? image.toJPEG(90) : null
  } catch {
    return null
  }
}

/**
 * Native so it is drawn above the page view. `id` is a bookmark or folder, or null for the bar's
 * empty space. Resolves with `rename` / `new-folder` when the renderer should show a name box.
 */
function showBookmarkMenu(
  sender: Electron.WebContents,
  id: string | null,
  x: number,
  y: number
): Promise<BookmarkMenuAction> {
  const win = BrowserWindow.fromWebContents(sender)
  const tabs = tabsFor(sender)
  const store = bookmarks
  const node = id ? store?.get(id) : undefined
  if (!win || !store || (id && !node)) return Promise.resolve(null)
  return new Promise((resolve) => {
    let result: BookmarkMenuAction = null
    const newFolder: MenuItemConstructorOptions = { label: t('bookmarkMenu.newFolder'), click: () => (result = 'new-folder') }
    const rename: MenuItemConstructorOptions = { label: t('bookmarkMenu.rename'), click: () => (result = 'rename') }
    let template: MenuItemConstructorOptions[]
    if (!node) {
      template = [newFolder]
    } else if (isBookmarkFolder(node)) {
      template = [
        rename,
        { label: t('bookmarkMenu.deleteFolder'), click: () => void deleteFolder(win, node.id) },
        { type: 'separator' },
        newFolder
      ]
    } else {
      const folders = store.folders()
      const moveTo: MenuItemConstructorOptions[] = [
        ...(node.folderId
          ? [
              { label: t('bookmarkMenu.moveOutOfFolder'), click: () => store.move(node.id, null, null) },
              ...(folders.length > 1 ? [{ type: 'separator' as const }] : [])
            ]
          : []),
        ...folders
          .filter((f) => f.id !== node.folderId)
          .map((f) => ({ label: f.title, click: () => store.move(node.id, f.id, null) }))
      ]
      template = [
        { label: t('bookmarkMenu.open'), click: () => tabs?.activeTabId != null && tabs.navigate(tabs.activeTabId, node.url) },
        { label: t('bookmarkMenu.openInNewTab'), click: () => tabs?.create(node.url) },
        { type: 'separator' },
        rename,
        {
          label: t('bookmarkMenu.moveToFolder'),
          submenu: moveTo.length > 0 ? moveTo : [{ label: t('bookmarkMenu.noFolders'), enabled: false }]
        },
        { label: t('bookmarkMenu.delete'), click: () => store.remove(node.id) },
        { type: 'separator' },
        newFolder
      ]
    }
    Menu.buildFromTemplate(template).popup({
      window: win,
      x: Math.round(x),
      y: Math.round(y),
      // `click` fires before `callback`.
      callback: () => setTimeout(() => resolve(result))
    })
  })
}

/** Deletes a folder; when it holds bookmarks, asks whether they go back to the bar (the default) or go too. */
async function deleteFolder(win: BrowserWindow, id: string): Promise<void> {
  const folder = bookmarks?.get(id)
  if (!bookmarks || !folder) return
  const count = bookmarks.children(id).length
  if (count === 0) return bookmarks.removeFolder(id, false)
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    message: t('bookmarkFolder.deleteQuestion', { title: folder.title }),
    detail: t('bookmarkFolder.deleteDetail', { count }),
    buttons: [t('bookmarkFolder.deleteFolderOnly'), t('bookmarkFolder.deleteWithBookmarks'), t('common.cancel')],
    defaultId: 0,
    cancelId: 2,
    noLink: true
  })
  if (response === 2) return
  bookmarks.removeFolder(id, response === 1)
}

interface CaptureState {
  captures: Map<number, Capture>
  savedPaths: Set<string>
}

const capturesByWindow = new WeakMap<WebContents, CaptureState>()
let nextCaptureId = 1

function captureState(sender: WebContents): CaptureState {
  let state = capturesByWindow.get(sender)
  if (!state) {
    state = { captures: new Map(), savedPaths: new Set() }
    capturesByWindow.set(sender, state)
    sender.once('destroyed', () => capturesByWindow.delete(sender))
  }
  return state
}

function pendingCapture(sender: WebContents, id: number): Capture {
  const capture = captureState(sender).captures.get(id)
  if (!capture) throw new Error(t('error.captureNotFound'))
  return capture
}

/** Native menu so it is drawn above the page view (an HTML dropdown would sit underneath it). */
function showCaptureMenu(sender: Electron.WebContents, x: number, y: number): Promise<CapturePreview | null> {
  const win = BrowserWindow.fromWebContents(sender)
  const tabs = tabsFor(sender)
  const activeId = tabs?.activeTabId
  const wc = activeId != null ? tabs?.webContentsOf(activeId) : undefined
  if (!win || !wc) return Promise.resolve(null)

  return new Promise((resolve, reject) => {
    let chosen = false
    const run = (mode: CaptureMode) => () => {
      chosen = true
      if (!sender.isDestroyed()) sender.send(IPC.captureStarted)
      capturePage(wc, mode).then((capture) => {
        const id = nextCaptureId++
        if (sender.isDestroyed()) return resolve(null)
        captureState(sender).captures.set(id, capture)
        resolve({ id, png: capture.png, width: capture.width, height: capture.height })
      }, reject)
    }
    Menu.buildFromTemplate([
      { label: t('captureMenu.visible'), click: run('visible') },
      { label: t('captureMenu.full'), click: run('full') }
    ]).popup({
      window: win,
      x: Math.round(x),
      y: Math.round(y),
      // `click` fires before `callback`, so an unset flag here means the menu was dismissed.
      callback: () => setTimeout(() => !chosen && resolve(null))
    })
  })
}

app.whenReady().then(() => {
  bookmarks = new BookmarkStore((list) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.send(IPC.bookmarksChanged, list)
  })
  registerI18nIpc()
  const menuDeps = { getTabs: (win: BrowserWindow | undefined) => tabsFor(win?.webContents), createWindow, toggleBookmark }
  buildAppMenu(menuDeps)
  // The app menu is built from the current language's labels, so a change rebuilds it in place.
  onLanguageChange(() => {
    buildAppMenu(menuDeps)
    for (const tabs of windowTabs.values()) tabs.refreshState()
  })
  registerThemeIpc()
  registerModelIpc()
  registerIpc()
  setTabResolver((contents) => {
    for (const tabs of windowTabs.values()) {
      const id = tabs.idOf(contents)
      if (id !== undefined) return id
    }
    return undefined
  })
  registerPasswordIpc()
  registerHistoryIpc(tabsFor)
  registerDownloads()
  // Saved passwords are never offered or filled while an AI agent may be driving the tabs.
  setPasswordAutofillBlocked(() => automation?.agentBusy() ?? false)
  createWindow()
  app.on('activate', () => {
    if (!regularWindow) createWindow()
  })
})

app.on('will-quit', (event) => {
  if (exiting) {
    event.preventDefault()
    return
  }
  if (event.defaultPrevented) return
  const historySaved = flushHistory()
  const downloadsSaved = flushDownloads()
  // A write failure is logged by its store. Leave that run on Electron's
  // normal exit path instead of arming a forced exit with unsaved PPB data.
  if (process.platform !== 'darwin' || !historySaved || !downloadsSaved) return
  event.preventDefault()
  exiting = true
  // Chromium normally writes cookies and DOM storage during its own teardown,
  // which the watchdog may cut short. Ask for those writes now.
  session.defaultSession.flushStorageData()
  void exitMacAfterCleanup([...privateCleanups, session.defaultSession.cookies.flushStore()])
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
