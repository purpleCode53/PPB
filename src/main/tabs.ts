import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { BrowserWindow, WebContentsView, type WebContents } from 'electron'
import type { Bounds, LoadError, PageContext, TabInfo, TabThumbnail, TabsState } from '@shared/types'
import { resolveInput } from './url'
import { openExternalSafely } from './security'

/** Local new-tab page bundled with the app, so opening a tab needs no network round trip. */
const NEW_TAB_URL = process.env.ELECTRON_RENDERER_URL
  ? `${process.env.ELECTRON_RENDERER_URL}/newtab.html`
  : pathToFileURL(join(__dirname, '../renderer/newtab.html')).href

function isNewTabUrl(url: string): boolean {
  return url === NEW_TAB_URL
}
/** How many closed tabs Cmd+Shift+T can bring back. */
const MAX_CLOSED_TABS = 25
/** Width of tab-overview thumbnails, in pixels (about 2× the card size, for Retina). */
const THUMBNAIL_WIDTH = 560
/** Chrome's zoom steps, as factors. */
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5]
/** Cap on page text handed to the AI layer, to keep prompts bounded. */
const MAX_PAGE_TEXT = 50_000
const MAX_SELECTION = 10_000
/** Page text for one question when several tabs go with it, split evenly between them. */
export const MAX_TABS_TEXT = 120_000
/** How long reading one tab's text may take before it is sent as "still loading". */
const PAGE_READ_TIMEOUT_MS = 2500
/** Every tab's page runs with these; popups created by Electron get them too. */
const TAB_WEB_PREFERENCES = { sandbox: true, contextIsolation: true, nodeIntegration: false } as const
/** URLs a page-created popup may start at (`window.open('', name)` opens about:blank first). */
const POPUP_URL = /^(https?:|about:blank$)/i
/** net::ERR_ABORTED: the load was stopped or replaced (user stop, new navigation); not a failure. */
const ERR_ABORTED = -3

interface Tab {
  id: number
  view: WebContentsView
  /** The page's webContents. Kept here because `view.webContents` is cleared once it is destroyed. */
  wc: WebContents
  favicon?: string
  loadError?: LoadError
}

export interface TabEvents {
  added: [id: number]
  removed: [id: number]
  found: [id: number, result: Electron.Result]
}

/**
 * Owns one WebContentsView per tab and keeps the UI renderer informed of tab state.
 * Emits `added` / `removed` so other layers (e.g. browser automation) can follow the tab set.
 */
export class TabManager extends EventEmitter<TabEvents> {
  private tabs = new Map<number, Tab>()
  private order: number[] = []
  private activeId: number | null = null
  private nextId = 1
  private bounds: Bounds = { x: 0, y: 0, width: 0, height: 0 }
  /** Recently closed tabs, newest last, for Cmd+Shift+T. */
  private closed: { url: string; index: number }[] = []

  constructor(
    private readonly window: BrowserWindow,
    private readonly onState: (state: TabsState) => void
  ) {
    super()
  }

  /** Opens a tab and activates it. `index` places it in the tab strip (default: at the end). */
  create(url?: string, index?: number): number {
    const view = new WebContentsView({ webPreferences: { ...TAB_WEB_PREFERENCES } })
    const id = this.attach(view, index)
    void view.webContents.loadURL(url ? resolveInput(url) : NEW_TAB_URL)
    return id
  }

  /**
   * Shows a page-created popup as a tab, keeping the webContents Electron made for it, so the
   * popup keeps its POST body, `window.name` and `window.opener` (form `target` popups need all three).
   */
  private adoptPopup(webContents: WebContents, index: number): void {
    this.attach(new WebContentsView({ webContents, webPreferences: { ...TAB_WEB_PREFERENCES } }), index)
  }

  /** Registers a view as a tab, wires its events and activates it. The caller loads its page. */
  private attach(view: WebContentsView, index?: number): number {
    const id = this.nextId++
    const tab: Tab = { id, view, wc: view.webContents }
    this.tabs.set(id, tab)
    if (index === undefined || index >= this.order.length) this.order.push(id)
    else this.order.splice(Math.max(0, index), 0, id)

    const wc = view.webContents
    const emit = (): void => this.emitState()
    wc.on('did-start-loading', emit)
    wc.on('did-stop-loading', emit)
    wc.on('did-navigate', emit)
    wc.on('did-navigate-in-page', emit)
    wc.on('page-title-updated', emit)
    // A new document starts clean: drop the last page's error screen and icon.
    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return
      if (tab.loadError || tab.favicon) {
        tab.loadError = undefined
        tab.favicon = undefined
        emit()
      }
    })
    wc.on('did-fail-load', (_e, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === ERR_ABORTED) return
      tab.loadError = { code, description, url }
      emit()
    })
    wc.on('page-favicon-updated', (_e, favicons) => {
      tab.favicon = favicons[0]
      emit()
    })
    wc.on('found-in-page', (_e, result) => this.emit('found', id, result))
    // The page closed itself (`window.close()` in a popup): drop its tab.
    wc.once('destroyed', () => {
      if (this.tabs.get(id) === tab) this.close(id)
    })
    wc.setWindowOpenHandler((details) => {
      const { url: target, frameName, postBody } = details
      // A named window (`window.open(url, 'name')`, `<form target="name">`) or a POST must stay
      // the page's own popup: Electron creates it, so the POST body, window.name and opener survive,
      // and a later submit to the same name reuses it instead of opening another tab.
      if (postBody || (frameName && frameName !== '_blank')) {
        if (!POPUP_URL.test(target)) return { action: 'deny' }
        return {
          action: 'allow',
          // Tabs outlive the tab that opened them, as in Chrome.
          outlivesOpener: true,
          overrideBrowserWindowOptions: { webPreferences: { ...TAB_WEB_PREFERENCES } },
          createWindow: (options) => {
            // Electron requires the webContents it passes in; never load the URL again ourselves.
            const popup = (options as { webContents?: WebContents }).webContents
            if (!popup) throw new Error('popup webContents missing')
            this.adoptPopup(popup, this.order.indexOf(id) + 1)
            return popup
          }
        }
      }
      // Other links that want a new window open as a new tab.
      if (/^https?:/i.test(target)) this.activate(this.create(target))
      // Non-web schemes (mailto:, app links) ask first; file:, javascript: etc. are refused.
      else void openExternalSafely(wc, target)
      return { action: 'deny' }
    })

    this.activate(id)
    this.emit('added', id)
    return id
  }

  close(id: number): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    const index = this.order.indexOf(id)
    const url = tab.wc.isDestroyed() ? '' : tab.wc.getURL()
    if (url && !isNewTabUrl(url)) {
      this.closed.push({ url, index })
      if (this.closed.length > MAX_CLOSED_TABS) this.closed.shift()
    }
    this.tabs.delete(id)
    this.window.contentView.removeChildView(tab.view)
    if (!tab.wc.isDestroyed()) tab.wc.close()
    this.order.splice(index, 1)
    this.emit('removed', id)

    if (this.activeId === id) {
      this.activeId = null
      const fallback = this.order[Math.min(index, this.order.length - 1)]
      if (fallback !== undefined) this.activate(fallback)
    }
    if (this.order.length === 0) this.create()
    else this.emitState()
  }

  activate(id: number): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    if (this.activeId !== null && this.activeId !== id) {
      const prev = this.tabs.get(this.activeId)
      if (prev) {
        this.window.contentView.removeChildView(prev.view)
        // The find bar closes on tab switch; don't leave its highlights behind.
        prev.view.webContents.stopFindInPage('keepSelection')
      }
    }
    this.activeId = id
    this.window.contentView.addChildView(tab.view)
    tab.view.setBounds(this.bounds)
    this.emitState()
  }

  /** Reopens the most recently closed tab where it was (Cmd+Shift+T). */
  reopenClosed(): void {
    const last = this.closed.pop()
    if (last) this.create(last.url, last.index)
  }

  /** Activates the tab `delta` places away from the active one, wrapping around. */
  activateRelative(delta: number): void {
    if (this.order.length === 0) return
    const current = this.activeId !== null ? this.order.indexOf(this.activeId) : 0
    const next = (current + delta + this.order.length) % this.order.length
    this.activate(this.order[next])
  }

  /** Activates the tab at `index` (0-based); -1 means the last tab. */
  activateAt(index: number): void {
    const id = index < 0 ? this.order[this.order.length - 1] : this.order[index]
    if (id !== undefined) this.activate(id)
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
    const tab = this.tabs.get(id)
    if (!tab) return
    // After a failed load, reload the address that failed rather than Chromium's error document.
    if (tab.loadError) void tab.view.webContents.loadURL(tab.loadError.url)
    else tab.view.webContents.reload()
  }

  /** Reload bypassing the cache (Cmd+Shift+R). */
  hardReload(id: number): void {
    this.tabs.get(id)?.view.webContents.reloadIgnoringCache()
  }

  /** Steps the page zoom through Chrome's levels: +1 in, -1 out, 0 back to 100%. */
  zoom(id: number, direction: -1 | 0 | 1): void {
    const wc = this.tabs.get(id)?.view.webContents
    if (!wc) return
    if (direction === 0) return wc.setZoomFactor(1)
    const current = wc.getZoomFactor()
    const next =
      direction > 0
        ? ZOOM_STEPS.find((f) => f > current + 0.001)
        : [...ZOOM_STEPS].reverse().find((f) => f < current - 0.001)
    if (next !== undefined) wc.setZoomFactor(next)
  }

  /**
   * Searches the page; results arrive through the `found` event.
   * `newSearch` starts over (the text changed); otherwise it steps to the next/previous match.
   */
  find(id: number, text: string, forward: boolean, newSearch: boolean): void {
    const wc = this.tabs.get(id)?.view.webContents
    // Electron's `findNext` option means "begin a new find session", despite its name.
    if (wc && text) wc.findInPage(text, { forward, findNext: newSearch })
  }

  stopFind(id: number): void {
    const wc = this.tabs.get(id)?.view.webContents
    if (wc && !wc.isDestroyed()) wc.stopFindInPage('keepSelection')
  }

  setBounds(bounds: Bounds): void {
    this.bounds = bounds
    const active = this.activeId !== null ? this.tabs.get(this.activeId) : undefined
    active?.view.setBounds(bounds)
  }

  /** Text snapshot of the active page, used as context for AI features. */
  getActivePageContext(): Promise<PageContext | null> {
    return this.activeId !== null ? this.getPageContext(this.activeId) : Promise.resolve(null)
  }

  /**
   * Text snapshot of one tab (URL, title, text, selection), or null for a new-tab page or an
   * unknown id. `maxText` lets several tabs sent with one question share a budget.
   */
  async getPageContext(id: number, maxText = MAX_PAGE_TEXT): Promise<PageContext | null> {
    const tab = this.tabs.get(id)
    if (!tab) return null
    const wc = tab.view.webContents
    if (isNewTabUrl(wc.getURL())) return null
    let text = ''
    let selection = ''
    let loading = false
    // executeJavaScript waits for a page that is still loading to finish, which can be never
    // (a server that doesn't answer). Give up after a moment and send the URL and title only.
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), PAGE_READ_TIMEOUT_MS)
    })
    try {
      const result = await Promise.race([
        wc.executeJavaScript(
          '[document.body ? document.body.innerText : "", String(getSelection() ?? "")]',
          true
        ) as Promise<[string, string]>,
        timedOut
      ])
      if (result === 'timeout') loading = true
      else [text, selection] = result
    } catch {
      // Pages like chrome error pages may refuse script execution.
    } finally {
      clearTimeout(timer)
    }
    if (wc.isDestroyed()) return null
    return {
      tabId: id,
      url: wc.getURL(),
      title: wc.getTitle(),
      text: String(text).slice(0, Math.min(maxText, MAX_PAGE_TEXT)),
      selection: String(selection).trim().slice(0, MAX_SELECTION) || undefined,
      loading: loading || undefined
    }
  }

  /** Closes every tab's page. Pages outlive their window otherwise (and keep playing audio, etc.). */
  dispose(): void {
    for (const tab of this.tabs.values()) {
      if (!tab.wc.isDestroyed()) tab.wc.close()
    }
    this.tabs.clear()
    this.order = []
    this.activeId = null
  }

  /**
   * Captures every tab for the all-tabs overview. Hidden tabs still hold their last frame,
   * so they capture too; a tab that fails comes back with `jpeg: null`.
   */
  async thumbnails(): Promise<TabThumbnail[]> {
    return Promise.all(
      this.order.map(async (id): Promise<TabThumbnail> => {
        const wc = this.tabs.get(id)?.view.webContents
        try {
          if (!wc || wc.isDestroyed()) return { id, jpeg: null }
          const image = await wc.capturePage(undefined, { stayHidden: true })
          if (image.isEmpty()) return { id, jpeg: null }
          const small = image.resize({ width: THUMBNAIL_WIDTH, quality: 'good' })
          return { id, jpeg: small.toJPEG(80) }
        } catch {
          return { id, jpeg: null }
        }
      })
    )
  }

  /** Tab ids in tab-strip order. */
  ids(): number[] {
    return [...this.order]
  }

  get activeTabId(): number | null {
    return this.activeId
  }

  webContentsOf(id: number): WebContents | undefined {
    return this.tabs.get(id)?.view.webContents
  }

  getState(): TabsState {
    return {
      activeId: this.activeId,
      tabs: this.order.map((id) => this.toInfo(this.tabs.get(id)!))
    }
  }

  private toInfo(tab: Tab): TabInfo {
    const wc = tab.view.webContents
    const isNewTab = !tab.loadError && (isNewTabUrl(wc.getURL()) || wc.getURL() === '')
    return {
      id: tab.id,
      url: isNewTab ? '' : (tab.loadError?.url ?? wc.getURL()),
      title: isNewTab ? '새 탭' : wc.getTitle() || wc.getURL(),
      isNewTab,
      favicon: tab.favicon,
      loadError: tab.loadError,
      isLoading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward()
    }
  }

  private emitState(): void {
    if (!this.window.isDestroyed()) this.onState(this.getState())
  }
}
