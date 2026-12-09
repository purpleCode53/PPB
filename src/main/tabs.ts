import { BrowserWindow, WebContentsView, shell } from 'electron'
import type { Bounds, PageContext, TabInfo, TabsState } from '@shared/types'
import { resolveInput } from './url'

const NEW_TAB_URL = 'https://www.google.com'
/** Cap on page text handed to the AI layer, to keep prompts bounded. */
const MAX_PAGE_TEXT = 50_000

interface Tab {
  id: number
  view: WebContentsView
  favicon?: string
}

/** Owns one WebContentsView per tab and keeps the UI renderer informed of tab state. */
export class TabManager {
  private tabs = new Map<number, Tab>()
  private order: number[] = []
  private activeId: number | null = null
  private nextId = 1
  private bounds: Bounds = { x: 0, y: 0, width: 0, height: 0 }

  constructor(
    private readonly window: BrowserWindow,
    private readonly onState: (state: TabsState) => void
  ) {}

  create(url: string = NEW_TAB_URL): number {
    const id = this.nextId++
    const view = new WebContentsView({
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
    })
    const tab: Tab = { id, view }
    this.tabs.set(id, tab)
    this.order.push(id)

    const wc = view.webContents
    const emit = (): void => this.emit()
    wc.on('did-start-loading', emit)
    wc.on('did-stop-loading', emit)
    wc.on('did-navigate', emit)
    wc.on('did-navigate-in-page', emit)
    wc.on('page-title-updated', emit)
    wc.on('page-favicon-updated', (_e, favicons) => {
      tab.favicon = favicons[0]
      emit()
    })
    // Links that want a new window open as a new tab instead.
    wc.setWindowOpenHandler(({ url: target }) => {
      if (/^https?:/i.test(target)) this.activate(this.create(target))
      else void shell.openExternal(target)
      return { action: 'deny' }
    })

    void wc.loadURL(resolveInput(url))
    this.activate(id)
    return id
  }

  close(id: number): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    const index = this.order.indexOf(id)
    this.window.contentView.removeChildView(tab.view)
    tab.view.webContents.close()
    this.tabs.delete(id)
    this.order.splice(index, 1)

    if (this.activeId === id) {
      this.activeId = null
      const fallback = this.order[Math.min(index, this.order.length - 1)]
      if (fallback !== undefined) this.activate(fallback)
    }
    if (this.order.length === 0) this.create()
    else this.emit()
  }

  activate(id: number): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    if (this.activeId !== null && this.activeId !== id) {
      const prev = this.tabs.get(this.activeId)
      if (prev) this.window.contentView.removeChildView(prev.view)
    }
    this.activeId = id
    this.window.contentView.addChildView(tab.view)
    tab.view.setBounds(this.bounds)
    this.emit()
  }

  navigate(id: number, input: string): void {
    void this.tabs.get(id)?.view.webContents.loadURL(resolveInput(input))
  }

  back(id: number): void {
    this.tabs.get(id)?.view.webContents.navigationHistory.goBack()
  }

  forward(id: number): void {
    this.tabs.get(id)?.view.webContents.navigationHistory.goForward()
  }

  reload(id: number): void {
    this.tabs.get(id)?.view.webContents.reload()
  }

  setBounds(bounds: Bounds): void {
    this.bounds = bounds
    const active = this.activeId !== null ? this.tabs.get(this.activeId) : undefined
    active?.view.setBounds(bounds)
  }

  /** Text snapshot of the active page, used as context for AI features. */
  async getActivePageContext(): Promise<PageContext | null> {
    const tab = this.activeId !== null ? this.tabs.get(this.activeId) : undefined
    if (!tab) return null
    const wc = tab.view.webContents
    let text = ''
    try {
      text = await wc.executeJavaScript('document.body ? document.body.innerText : ""', true)
    } catch {
      // Pages like chrome error pages may refuse script execution.
    }
    return { url: wc.getURL(), title: wc.getTitle(), text: String(text).slice(0, MAX_PAGE_TEXT) }
  }

  getState(): TabsState {
    return {
      activeId: this.activeId,
      tabs: this.order.map((id) => this.toInfo(this.tabs.get(id)!))
    }
  }

  private toInfo(tab: Tab): TabInfo {
    const wc = tab.view.webContents
    return {
      id: tab.id,
      url: wc.getURL(),
      title: wc.getTitle() || 'New Tab',
      favicon: tab.favicon,
      isLoading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward()
    }
  }

  private emit(): void {
    if (!this.window.isDestroyed()) this.onState(this.getState())
  }
}
