import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, Menu, shell } from 'electron'
import { IPC, type AskOptions, type Bounds, type CaptureMode, type CapturePreview } from '@shared/types'
import { TabManager } from './tabs'
import { createAiProvider, listAgents, type AiProvider } from './ai'
import { Automation } from './automation'
import { loadDevEnv, loadSettings } from './settings'
import { capturePage, copyCapture, saveCapture, type Capture } from './capture'

loadDevEnv()

let tabs: TabManager | null = null
let automation: Automation | null = null
let ai: AiProvider | null = null

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 640,
    minHeight: 400,
    show: false,
    backgroundColor: '#1e1f22',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 14, y: 14 },
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  tabs = new TabManager(win, (state) => win.webContents.send(IPC.tabsState, state))
  automation = new Automation(tabs)
  if (loadSettings().automation.exposeEndpoint) {
    void automation.publish().then((endpoint) => console.log(`[automation] CDP endpoint: ${endpoint}`))
  }

  win.once('ready-to-show', () => win.show())
  win.webContents.once('did-finish-load', () => {
    if (tabs && tabs.getState().tabs.length === 0) tabs.create()
  })
  win.on('closed', () => {
    // The agent's MCP server was attached to this window's tabs; start over with the next window.
    ai?.dispose()
    ai = null
    automation?.stop()
    automation = null
    tabs = null
  })

  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

function registerIpc(): void {
  ipcMain.handle(IPC.tabsCreate, (_e, url?: string) => tabs?.create(url))
  ipcMain.handle(IPC.tabsClose, (_e, id: number) => tabs?.close(id))
  ipcMain.handle(IPC.tabsActivate, (_e, id: number) => tabs?.activate(id))
  ipcMain.handle(IPC.tabsNavigate, (_e, id: number, input: string) => tabs?.navigate(id, input))
  ipcMain.handle(IPC.tabsBack, (_e, id: number) => tabs?.back(id))
  ipcMain.handle(IPC.tabsForward, (_e, id: number) => tabs?.forward(id))
  ipcMain.handle(IPC.tabsReload, (_e, id: number) => tabs?.reload(id))
  ipcMain.handle(IPC.tabsGetState, () => tabs?.getState() ?? { tabs: [], activeId: null })
  ipcMain.on(IPC.layoutSetBounds, (_e, bounds: Bounds) => tabs?.setBounds(bounds))
  ipcMain.handle(IPC.aiPageContext, () => tabs?.getActivePageContext() ?? null)
  ipcMain.handle(IPC.aiAgents, () => listAgents())
  ipcMain.handle(IPC.aiAsk, async (e, question: string, options: AskOptions = {}) => {
    ai ??= createAiProvider(async () => {
      if (!automation) throw new Error('브라우저 창이 없습니다.')
      return automation.browserMcp()
    })
    const page = options.includePage === false ? null : ((await tabs?.getActivePageContext()) ?? null)
    return ai.ask({
      question,
      agent: options.agent,
      page,
      onEvent: (event) => {
        if (!e.sender.isDestroyed()) e.sender.send(IPC.aiEvent, event)
      }
    })
  })
  ipcMain.handle(IPC.aiStop, () => ai?.stop())
  ipcMain.handle(IPC.aiReset, () => ai?.reset())
  ipcMain.handle(IPC.captureMenu, (e, x: number, y: number) => showCaptureMenu(e.sender, x, y))
  ipcMain.handle(IPC.captureSave, (e, id: number) =>
    saveCapture(BrowserWindow.fromWebContents(e.sender), pendingCapture(id))
  )
  ipcMain.handle(IPC.captureCopy, (_e, id: number) => copyCapture(pendingCapture(id)))
  ipcMain.handle(IPC.captureDiscard, (_e, id: number) => void captures.delete(id))
  ipcMain.handle(IPC.captureReveal, (_e, path: string) => shell.showItemInFolder(path))
}

/** Captures waiting in a preview, by id. Removed when the preview closes. */
const captures = new Map<number, Capture>()
let nextCaptureId = 1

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

/**
 * Chrome-style app menu. Electron's default menu binds Cmd+W to "Close Window",
 * which would close every tab at once; here it closes only the active tab.
 */
function buildAppMenu(): void {
  const isMac = process.platform === 'darwin'
  const closeTab = (win: BrowserWindow | undefined): void => {
    if (!tabs) return win?.close()
    const id = tabs.activeTabId
    // Like Chrome, closing the last tab closes the window.
    if (id == null || tabs.getState().tabs.length <= 1) return win?.close()
    tabs.close(id)
  }
  const reloadTab = (): void => {
    const id = tabs?.activeTabId
    if (id != null) tabs?.reload(id)
  }

  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(isMac ? [{ role: 'appMenu' as const }] : []),
      {
        label: '파일',
        submenu: [
          {
            label: '새 탭',
            accelerator: 'CmdOrCtrl+T',
            click: () => (tabs ? tabs.create() : createWindow())
          },
          {
            label: '탭 닫기',
            accelerator: 'CmdOrCtrl+W',
            click: (_item, win) => closeTab(win as BrowserWindow | undefined)
          },
          { label: '창 닫기', accelerator: 'CmdOrCtrl+Shift+W', role: 'close' }
        ]
      },
      { role: 'editMenu' },
      {
        label: '보기',
        submenu: [
          { label: '새로고침', accelerator: 'CmdOrCtrl+R', click: reloadTab },
          { type: 'separator' },
          { role: 'toggleDevTools' },
          { type: 'separator' },
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { type: 'separator' },
          { role: 'togglefullscreen' }
        ]
      },
      { role: 'windowMenu' }
    ])
  )
}

app.whenReady().then(() => {
  buildAppMenu()
  registerIpc()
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
