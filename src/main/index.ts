import { join } from 'node:path'
import { app, BrowserWindow, ipcMain } from 'electron'
import { IPC, type Bounds } from '@shared/types'
import { TabManager } from './tabs'
import { askAboutPage } from './ai'

let tabs: TabManager | null = null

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

  win.once('ready-to-show', () => win.show())
  win.webContents.once('did-finish-load', () => {
    if (tabs && tabs.getState().tabs.length === 0) tabs.create()
  })
  win.on('closed', () => {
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
  ipcMain.handle(IPC.aiAsk, async (_e, question: string) =>
    askAboutPage(question, (await tabs?.getActivePageContext()) ?? null)
  )
}

app.whenReady().then(() => {
  registerIpc()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
