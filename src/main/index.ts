import { join } from 'node:path'
import { app, BrowserWindow, dialog, Menu, shell, type MenuItemConstructorOptions } from 'electron'
import {
  IPC,
  MAX_ASK_TABS,
  isBookmarkFolder,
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
import { loadDevEnv, loadSettings } from './settings'
import { buildAppMenu } from './menu'
import { registerPasswordIpc, setPasswordAutofillBlocked } from './passwords'
import { registerCommandsIpc } from './commands'
import { registerDownloads } from './downloads'
import { capturePage, copyCapture, saveCapture, type Capture } from './capture'
import { guardUiWindow, handle, installSecurityGuards, on, setTabResolver } from './security'
import { BookmarkStore, readJson, writeJson } from './bookmarks'
import { getHistory, registerHistoryIpc } from './history'
import { attachImage, clearAttachments, discardAttachment, imageNote, takeAttachments } from './ai/attachments'
import { PageTranslator, registerTranslateIpc } from './translate'

loadDevEnv()
installSecurityGuards()

let tabs: TabManager | null = null
let automation: Automation | null = null
let ai: AiProvider | null = null
/** Set while a question's tabs are being read; calling it abandons that question. */
let cancelGather: (() => void) | null = null
let bookmarks: BookmarkStore | null = null
let translator: PageTranslator | null = null

/** Pinned tabs' URLs, restored when the app starts. */
const pinnedTabsPath = (): string => join(app.getPath('userData'), 'pinned-tabs.json')

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 640,
    minHeight: 400,
    show: false,
    backgroundColor: '#eef0f3',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 14, y: 14 },
    webPreferences: {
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
  tabs = new TabManager(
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
  const tabManager = tabs
  tabs.on('added', (id) => {
    const wc = tabManager.webContentsOf(id)
    if (wc) getHistory().track(wc)
  })
  tabs.on('found', (id, result) => {
    if (id === tabs?.activeTabId && !win.isDestroyed()) {
      win.webContents.send(IPC.findResult, {
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches
      })
    }
  })
  translator = new PageTranslator(tabs, win)
  automation = new Automation(tabs, () => (win.isDestroyed() ? null : win.webContents))
  if (loadSettings().automation.exposeEndpoint) {
    void automation.publish().then((endpoint) => console.log(`[automation] CDP endpoint: ${endpoint}`))
  }

  win.once('ready-to-show', () => win.show())
  win.webContents.once('did-finish-load', () => {
    if (!tabs || tabs.getState().tabs.length > 0) return
    // The first window gets the pinned tabs back; later windows (Cmd+N-less "activate") would duplicate them.
    if (BrowserWindow.getAllWindows().length === 1) {
      const saved = readJson<unknown>(pinnedTabsPath(), [])
      const urls = Array.isArray(saved) ? saved.filter((u): u is string => typeof u === 'string') : []
      for (const url of urls) tabs.create(url || undefined, undefined, { pinned: true, activate: false })
    }
    tabs.create()
  })
  win.on('closed', () => {
    // The agent's MCP server was attached to this window's tabs; start over with the next window.
    ai?.dispose()
    ai = null
    automation?.stop()
    automation = null
    translator?.dispose()
    translator = null
    tabs?.dispose()
    tabs = null
  })

  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

function registerIpc(): void {
  registerCommandsIpc()
  registerTranslateIpc(() => translator)
  handle(IPC.tabsCreate, (_e, url?: string) => tabs?.create(url))
  handle(IPC.tabsClose, (e, id: number) => {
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
  handle(IPC.tabsActivate, (_e, id: number) => tabs?.activate(id))
  handle(IPC.tabsNavigate, (_e, id: number, input: string) => tabs?.navigate(id, input))
  handle(IPC.tabsBack, (_e, id: number) => tabs?.back(id))
  handle(IPC.tabsForward, (_e, id: number) => tabs?.forward(id))
  handle(IPC.tabsReload, (_e, id: number) => tabs?.reload(id))
  handle(IPC.tabsGetState, () => tabs?.getState() ?? { tabs: [], activeId: null })
  handle(IPC.tabsThumbnails, () => tabs?.thumbnails() ?? [])
  handle(IPC.tabsMenu, (e, id: number, x: number, y: number) => showTabMenu(e.sender, id, x, y))
  handle(IPC.bookmarksList, () => bookmarks?.list() ?? [])
  handle(IPC.bookmarksToggle, (_e, tabId: number) => toggleBookmark(tabId))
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
  handle(IPC.layoutPageSnapshot, () => activePageSnapshot())
  on(IPC.layoutSetBounds, (_e, bounds: Bounds) => tabs?.setBounds(bounds))
  handle(IPC.aiPageContext, () => tabs?.getActivePageContext() ?? null)
  handle(IPC.aiAgents, () => listAgents())
  handle(IPC.aiAsk, async (e, question: string, options: AskOptions = {}) => {
    ai ??= createAiProvider({
      mcp: async (agent) => {
        if (!automation) throw new Error('브라우저 창이 없습니다.')
        return automation.browserMcp(agent)
      },
      setBusy: (agent, busy) => automation?.setBusy(agent, busy),
      reviewTool: async (agent, tool, input, options) =>
        automation ? automation.reviewTool(agent, tool, input, options) : { allow: false, reason: '브라우저 창이 없습니다.' }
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
    if (gathered === 'cancelled') return { stopped: true }
    const pages = gathered.filter((p): p is PageContext => !!p)
    // The selection belongs to the tab the user is looking at; leftovers in other tabs would confuse.
    for (const p of pages) if (p.tabId !== activeId) delete p.selection
    // The agent may move freely among the sites of the user's open tabs and the ones the question
    // names; any other site waits for the user (src/main/safety).
    const agentId = options.agent ?? loadSettings().ai.defaultAgent
    automation?.safety.setScope(agentId, tabs?.getState().tabs.map((t) => t.url) ?? [], question)
    return ai.ask({
      question: images.length ? `${imageNote(images.length)}\n\n${question}` : question,
      agent: options.agent,
      pages,
      activeTabId: activeId,
      images,
      onEvent: (event) => {
        if (!e.sender.isDestroyed()) e.sender.send(IPC.aiEvent, event)
      }
    })
  })
  handle(IPC.aiStop, () => {
    cancelGather?.()
    // A pending confirmation is refused with the answer: the agent is told no, not left hanging.
    automation?.safety.cancel('사용자가 답변을 중단했습니다.')
    ai?.stop()
  })
  // 멈추기: unlike ■ (which lets the agent wind down and keep its browser connection), the agent
  // loses the tabs first, at once, and gets them back only with the next question.
  handle(IPC.aiTakeOver, () => {
    cancelGather?.()
    automation?.takeOver()
    ai?.stop()
  })
  handle(IPC.aiConfirmAnswer, (_e, id: string, answer: ConfirmAnswer) => {
    if (typeof id !== 'string' || !answer || typeof answer !== 'object') return
    const reason = !answer.allow && typeof answer.reason === 'string' ? answer.reason.slice(0, 1000) : undefined
    automation?.safety.answer(id, answer.allow === true ? { allow: true } : { allow: false, reason })
  })
  handle(IPC.aiReset, () => {
    cancelGather?.()
    clearAttachments()
    automation?.safety.cancel('새 대화를 시작했습니다.')
    automation?.safety.forgetSites()
    ai?.reset()
  })
  on(IPC.findStart, (_e, text: string, forward: boolean, newSearch: boolean) => {
    const id = tabs?.activeTabId
    if (id != null) tabs?.find(id, text, forward, newSearch)
  })
  on(IPC.findStop, (_e, focusPage: boolean) => {
    const id = tabs?.activeTabId
    if (id == null) return
    tabs?.stopFind(id)
    if (focusPage) tabs?.webContentsOf(id)?.focus()
  })
  handle(IPC.captureMenu, (e, x: number, y: number) => showCaptureMenu(e.sender, x, y))
  handle(IPC.captureSave, async (e, id: number) => {
    const path = await saveCapture(BrowserWindow.fromWebContents(e.sender), pendingCapture(id))
    if (path) savedPaths.add(path)
    return path
  })
  handle(IPC.captureCopy, (_e, id: number) => copyCapture(pendingCapture(id)))
  handle(IPC.captureDiscard, (_e, id: number) => void captures.delete(id))
  // Only files this session saved, so the UI can't be used to probe arbitrary paths.
  handle(IPC.captureReveal, (_e, path: string) => {
    if (savedPaths.has(path)) shell.showItemInFolder(path)
  })
  // The preview's capture moves to the AI attachments (by id; the renderer never passes paths or bytes).
  handle(IPC.captureAttachToAi, (_e, id: number) => {
    const attachment = attachImage(pendingCapture(id).png)
    captures.delete(id)
    return attachment
  })
  handle(IPC.captureDiscardAttachment, (_e, id: number) => discardAttachment(Number(id)))
}

/** Adds the tab's page to the bookmarks, or removes it (star button, Cmd+D). */
function toggleBookmark(tabId: number): void {
  const tab = tabs?.getState().tabs.find((t) => t.id === tabId)
  if (!tab || tab.isNewTab || !tab.url) return
  bookmarks?.toggle({ url: tab.url, title: tab.title, favicon: tab.favicon })
}

/** Native so it is drawn above the page view, like the capture menu. */
function showTabMenu(sender: Electron.WebContents, id: number, x: number, y: number): Promise<void> {
  const win = BrowserWindow.fromWebContents(sender)
  const tab = tabs?.getState().tabs.find((t) => t.id === id)
  if (!win || !tabs || !tab) return Promise.resolve()
  const manager = tabs
  return new Promise((resolve) => {
    Menu.buildFromTemplate([
      { label: tab.pinned ? '탭 고정 해제' : '탭 고정', click: () => manager.setPinned(id, !tab.pinned) },
      { type: 'separator' },
      {
        label: '탭 닫기',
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
async function activePageSnapshot(): Promise<Uint8Array | null> {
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
  const store = bookmarks
  const node = id ? store?.get(id) : undefined
  if (!win || !store || (id && !node)) return Promise.resolve(null)
  return new Promise((resolve) => {
    let result: BookmarkMenuAction = null
    const newFolder: MenuItemConstructorOptions = { label: '새 폴더...', click: () => (result = 'new-folder') }
    const rename: MenuItemConstructorOptions = { label: '이름 바꾸기...', click: () => (result = 'rename') }
    let template: MenuItemConstructorOptions[]
    if (!node) {
      template = [newFolder]
    } else if (isBookmarkFolder(node)) {
      template = [
        rename,
        { label: '삭제...', click: () => void deleteFolder(win, node.id) },
        { type: 'separator' },
        newFolder
      ]
    } else {
      const folders = store.folders()
      const moveTo: MenuItemConstructorOptions[] = [
        ...(node.folderId
          ? [
              { label: '폴더에서 꺼내기 (북마크 바)', click: () => store.move(node.id, null, null) },
              ...(folders.length > 1 ? [{ type: 'separator' as const }] : [])
            ]
          : []),
        ...folders
          .filter((f) => f.id !== node.folderId)
          .map((f) => ({ label: f.title, click: () => store.move(node.id, f.id, null) }))
      ]
      template = [
        { label: '열기', click: () => tabs?.activeTabId != null && tabs.navigate(tabs.activeTabId, node.url) },
        { label: '새 탭에서 열기', click: () => tabs?.create(node.url) },
        { type: 'separator' },
        rename,
        {
          label: '폴더로 이동',
          submenu: moveTo.length > 0 ? moveTo : [{ label: '폴더가 없습니다', enabled: false }]
        },
        { label: '삭제', click: () => store.remove(node.id) },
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
    message: `'${folder.title}' 폴더를 삭제할까요?`,
    detail: `폴더 안에 북마크 ${count}개가 있습니다. 폴더만 삭제하면 북마크는 북마크 바로 돌아옵니다.`,
    buttons: ['폴더만 삭제', '북마크까지 삭제', '취소'],
    defaultId: 0,
    cancelId: 2,
    noLink: true
  })
  if (response === 2) return
  bookmarks.removeFolder(id, response === 1)
}

/** Captures waiting in a preview, by id. Removed when the preview closes. */
const captures = new Map<number, Capture>()
let nextCaptureId = 1
/** Paths saved from a capture preview this session; the only ones `capture:reveal` will show. */
const savedPaths = new Set<string>()

function pendingCapture(id: number): Capture {
  const capture = captures.get(id)
  if (!capture) throw new Error('캡처를 찾을 수 없습니다.')
  return capture
}

/** Native menu so it is drawn above the page view (an HTML dropdown would sit underneath it). */
function showCaptureMenu(sender: Electron.WebContents, x: number, y: number): Promise<CapturePreview | null> {
  const win = BrowserWindow.fromWebContents(sender)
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
        captures.set(id, capture)
        resolve({ id, png: capture.png, width: capture.width, height: capture.height })
      }, reject)
    }
    Menu.buildFromTemplate([
      { label: '보이는 영역 캡처', click: run('visible') },
      { label: '전체 페이지 캡처', click: run('full') }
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
  buildAppMenu({ getTabs: () => tabs, createWindow, toggleBookmark })
  registerIpc()
  setTabResolver((contents) => tabs?.idOf(contents))
  registerPasswordIpc()
  registerHistoryIpc(() => tabs)
  registerDownloads()
  // Saved passwords are never offered or filled while an AI agent may be driving the tabs.
  setPasswordAutofillBlocked(() => automation?.agentBusy() ?? false)
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('will-quit', () => {
  ai?.dispose()
  automation?.stop()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
