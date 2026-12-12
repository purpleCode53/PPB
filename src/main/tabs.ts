import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { BrowserWindow, WebContentsView, type Session, type WebContents } from 'electron'
import { MAX_LIVE_OVERVIEW, type Bounds, type LoadError, type OverviewCell, type PageContext, type TabInfo, type TabThumbnail, type TabsState } from '@shared/types'
import { isIncognito } from './incognito'
import { resolveInput } from './url'
import { openExternalSafely } from './security'
import { exitPageFullscreen, WindowFullscreen } from './fullscreen'
import { INCOGNITO_TAB_URL, NEW_TAB_URL, isNewTabUrl } from './internalPages'
import { t } from './i18n'

/** How many closed tabs Cmd+Shift+T can bring back. */
const MAX_CLOSED_TABS = 25
/** Width of tab-overview thumbnails, in pixels (about 2× the card size, for Retina). */
const THUMBNAIL_WIDTH = 560
/** Smallest zoom Chromium allows; overview cards never scale a page below it. */
const MIN_ZOOM = 0.25
/** Chrome's zoom steps, as factors. */
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5]
/** Cap on page text handed to the AI layer, to keep prompts bounded. */
const MAX_PAGE_TEXT = 50_000
const MAX_SELECTION = 10_000
/** Page text for one question when several tabs go with it, split evenly between them. */
export const MAX_TABS_TEXT = 120_000
/** How long reading one tab's text may take before it is sent as "still loading". */
const PAGE_READ_TIMEOUT_MS = 2500
/**
 * Every tab's page runs with these; popups created by Electron get them too.
 * HTML fullscreen doesn't resize the window by itself: TabManager does it (see WindowFullscreen).
 * The preload runs in its own isolated world and exposes nothing to the page; it only handles
 * login forms (src/preload/tab.ts, src/main/passwords.ts).
 */
const TAB_WEB_PREFERENCES = {
  sandbox: true,
  contextIsolation: true,
  nodeIntegration: false,
  disableHtmlFullscreenWindowResize: true,
  preload: join(__dirname, '../preload/tab.js')
} as const
/** URLs a page-created popup may start at (`window.open('', name)` opens about:blank first). */
const POPUP_URL = /^(https?:|about:blank$)/i
/** Gap between the two resizes that make Chromium resend a page's view state. */
const RESYNC_DELAY_MS = 50
/** net::ERR_ABORTED: the load was stopped or replaced (user stop, new navigation); not a failure. */
const ERR_ABORTED = -3

interface Tab {
  id: number
  view: WebContentsView
  /** The page's webContents. Kept here because `view.webContents` is cleared once it is destroyed. */
  wc: WebContents
  favicon?: string
  loadError?: LoadError
  pinned: boolean
  /**
   * A main-frame navigation to a new document has started and not committed yet. The page still
   * reports the old site, so the overview must not scale it down: that would be the old site again.
   */
  navigating?: boolean
}

export interface TabEvents {
  added: [id: number]
  removed: [id: number]
  found: [id: number, result: Electron.Result]
  /** A page shown live in the overview took keyboard focus. */
  overviewFocus: [id: number]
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
  private closed: { url: string; index: number; pinned: boolean }[] = []
  /** Last pinned-tab URLs handed to `onPinnedChange`, to report only real changes. */
  private lastPinned = '[]'
  /** The tab whose page is in HTML fullscreen (a video, a game): it covers the whole window. */
  private fullscreenId: number | null = null
  /** Tabs whose page entered or left fullscreen since the window last finished a fullscreen transition. */
  private fullscreenChanged = new Set<number>()
  private readonly windowFullscreen: WindowFullscreen
  private readonly session: Session
  /**
   * While the all-tabs overview is open: the card each live page sits in. Every page in it is
   * attached to the window, scaled down with page zoom, and takes real input.
   */
  private overview: Map<number, Bounds> | null = null
  /**
   * Page zoom of each site (Chromium keeps zoom per host) before the overview scaled it down,
   * put back when the page leaves the overview.
   */
  private overviewZoom = new Map<string, number>()
  /** Width the page area last had, the full size an overview card scales a page from. */
  private pageWidth = 0

  constructor(
    private readonly window: BrowserWindow,
    private readonly onState: (state: TabsState) => void,
    /** Called with the pinned tabs' URLs (in order) whenever they change, so they can be restored. */
    private readonly onPinnedChange?: (urls: string[]) => void
  ) {
    super()
    this.session = window.webContents.session
    // Leaving the window's fullscreen (green button, menu) ends the page's fullscreen too.
    this.windowFullscreen = new WindowFullscreen(window, () => this.exitFullscreenTab())
    window.on('enter-full-screen', () => this.resyncFullscreenPages())
    window.on('leave-full-screen', () => this.resyncFullscreenPages())
    // A fullscreen page follows the window's size, including through fullscreen transitions.
    window.on('resize', () => {
      if (this.fullscreenId !== null) this.layout()
    })
  }

  private get pagePreferences(): Electron.WebPreferences {
    return {
      ...TAB_WEB_PREFERENCES,
      session: this.session,
      preload: isIncognito(this.session) ? undefined : TAB_WEB_PREFERENCES.preload
    }
  }

  /**
   * Opens a tab and activates it. `index` places it in the tab strip (default: at the end).
   * Pinned tabs always stay in front of the others, so `index` is kept within the tab's own group.
   * `activate: false` opens it in the background (restoring pinned tabs at startup).
   */
  create(url?: string, index?: number, options: { pinned?: boolean; activate?: boolean } = {}): number {
    const view = new WebContentsView({ webPreferences: this.pagePreferences })
    const id = this.attach(view, index, options.pinned ?? false, options.activate ?? true)
    const startUrl = isIncognito(this.session) ? INCOGNITO_TAB_URL : NEW_TAB_URL
    void view.webContents.loadURL(url ? resolveInput(url) : startUrl)
    return id
  }

  /** Number of pinned tabs; they occupy `order[0 .. pinnedCount - 1]`. */
  private pinnedCount(): number {
    let n = 0
    while (n < this.order.length && this.tabs.get(this.order[n])?.pinned) n++
    return n
  }

  /** Where a tab of the given kind may go: pinned tabs within the pinned group, others after it. */
  private clampIndex(index: number | undefined, pinned: boolean): number {
    const split = this.pinnedCount()
    const [min, max] = pinned ? [0, split] : [split, this.order.length]
    return Math.min(max, Math.max(min, index ?? max))
  }

  isPinned(id: number): boolean {
    return this.tabs.get(id)?.pinned ?? false
  }

  /** Pins a tab (it moves to the end of the pinned group) or unpins it (to the start of the others). */
  setPinned(id: number, pinned: boolean): void {
    const tab = this.tabs.get(id)
    if (!tab || tab.pinned === pinned) return
    this.order.splice(this.order.indexOf(id), 1)
    tab.pinned = pinned
    this.order.splice(this.pinnedCount(), 0, id)
    this.emitState()
  }

  /**
   * Shows a page-created popup as a tab, keeping the webContents Electron made for it, so the
   * popup keeps its POST body, `window.name` and `window.opener` (form `target` popups need all three).
   */
  private adoptPopup(webContents: WebContents, index: number): void {
    if (webContents.session !== this.session) {
      webContents.close()
      throw new Error('Popup session does not match its opener')
    }
    this.attach(new WebContentsView({ webContents, webPreferences: this.pagePreferences }), index)
  }

  /** Registers a view as a tab, wires its events and activates it. The caller loads its page. */
  private attach(view: WebContentsView, index?: number, pinned = false, activate = true): number {
    const id = this.nextId++
    const tab: Tab = { id, view, wc: view.webContents, pinned }
    this.order.splice(this.clampIndex(index, pinned), 0, id)
    this.tabs.set(id, tab)

    const wc = view.webContents
    // Registered before the listeners below, which lay the overview out again.
    const settled = (): void => {
      tab.navigating = false
    }
    wc.on('did-navigate', settled)
    wc.on('did-fail-load', (_e, _code, _description, _url, isMainFrame) => {
      if (isMainFrame) settled()
    })
    wc.on('did-stop-loading', settled)
    const emit = (): void => {
      // A page that navigated inside its overview card is scaled down again for its new site.
      if (this.overview?.has(id)) this.layout()
      this.emitState()
    }
    wc.on('did-start-loading', emit)
    wc.on('did-stop-loading', emit)
    wc.on('did-navigate', emit)
    wc.on('did-navigate-in-page', emit)
    wc.on('page-title-updated', emit)
    // A new document starts clean: drop the last page's error screen and icon.
    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return
      // Leaving a site while it is scaled down for the overview: give that site its zoom back first,
      // and don't scale the page again until the new site has committed (see `navigating`).
      tab.navigating = true
      if (this.overview) this.restoreZoom(tab)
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
    wc.on('focus', () => {
      if (this.overview?.has(id)) this.emit('overviewFocus', id)
    })
    wc.on('enter-html-full-screen', () => this.onPageFullscreen(id, true))
    wc.on('leave-html-full-screen', () => this.onPageFullscreen(id, false))
    // The page closed itself (`window.close()` in a popup): drop its tab.
    wc.once('destroyed', () => {
      if (this.tabs.get(id) === tab) this.close(id)
    })
    wc.setWindowOpenHandler((details) => {
      const { url: target, frameName, postBody } = details
      // A named window (`window.open(url, 'name')`, `<form target="name">`) or a POST must stay
      // the page's own popup: Electron creates it, so the POST body, window.name and opener survive,
      // and a later submit to the same name reuses it instead of opening another tab.
      // Private tabs also keep ordinary web popups in their own partition, including about:blank.
      const privatePopup = isIncognito(wc) && POPUP_URL.test(target)
      if (privatePopup || postBody || (frameName && frameName !== '_blank')) {
        if (!POPUP_URL.test(target)) return { action: 'deny' }
        return {
          action: 'allow',
          // Tabs outlive the tab that opened them, as in Chrome.
          outlivesOpener: true,
          overrideBrowserWindowOptions: { webPreferences: this.pagePreferences },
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

    if (activate || this.activeId === null) this.activate(id)
    else this.emitState()
    this.emit('added', id)
    return id
  }

  close(id: number): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    const index = this.order.indexOf(id)
    const url = tab.wc.isDestroyed() ? '' : tab.wc.getURL()
    if (!isIncognito(this.session) && url && !isNewTabUrl(url)) {
      this.closed.push({ url, index, pinned: tab.pinned })
      if (this.closed.length > MAX_CLOSED_TABS) this.closed.shift()
    }
    // A closing page may never report leaving fullscreen.
    if (this.fullscreenId === id) this.onPageFullscreen(id, false)
    // Zoom belongs to the site, not the page: don't leave the site scaled down for its other tabs.
    if (this.overview) this.restoreZoom(tab)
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
    // Switching tabs ends another page's fullscreen, as in Chrome.
    if (this.fullscreenId !== null && this.fullscreenId !== id) this.exitFullscreenTab()
    if (this.activeId !== null && this.activeId !== id) {
      const prev = this.tabs.get(this.activeId)
      if (prev) {
        // The overview places every page itself.
        if (!this.overview) this.window.contentView.removeChildView(prev.view)
        // The find bar closes on tab switch; don't leave its highlights behind.
        prev.view.webContents.stopFindInPage('keepSelection')
      }
    }
    this.activeId = id
    if (!this.overview) this.window.contentView.addChildView(tab.view)
    this.layout()
    this.emitState()
  }

  /**
   * A page entered or left HTML fullscreen. The page's own state flips at once; the window
   * follows through WindowFullscreen, which never starts a transition while one is running.
   */
  private onPageFullscreen(id: number, fullscreen: boolean): void {
    const tab = this.tabs.get(id)
    if (!tab) return
    this.fullscreenChanged.add(id)
    if (fullscreen) {
      // Only the visible tab may cover the window, and not from an overview card.
      if (id !== this.activeId || this.overview) return exitPageFullscreen(tab.wc)
      this.fullscreenId = id
      // Leave a fullscreen window the user chose alone; otherwise the page gets the screen.
      if (this.windowFullscreen.managed || !this.window.isFullScreen()) this.windowFullscreen.set(true)
    } else {
      if (this.fullscreenId !== id) return
      this.fullscreenId = null
      if (this.windowFullscreen.managed) this.windowFullscreen.set(false)
    }
    this.layout()
  }

  /** Takes the fullscreen page (if any) back into its tab. */
  private exitFullscreenTab(): void {
    const id = this.fullscreenId
    if (id === null) return
    const tab = this.tabs.get(id)
    // Don't wait for the page: a page that ignores the request must not keep covering the window.
    this.onPageFullscreen(id, false)
    if (tab) exitPageFullscreen(tab.wc)
  }

  /**
   * Electron reports a page as "fullscreen pending" while the window is mid-transition, so a page
   * that left fullscreen during one is still told it is fullscreen (its `exitFullscreen()` never
   * settles) until something makes Chromium resend the page's view state. A 1px resize does.
   */
  private resyncFullscreenPages(): void {
    const changed = this.fullscreenChanged
    this.fullscreenChanged = new Set()
    const tab = this.activeId !== null ? this.tabs.get(this.activeId) : undefined
    if (!tab || !changed.has(tab.id)) return
    const b = tab.view.getBounds()
    if (b.width < 2) return
    tab.view.setBounds({ ...b, width: b.width - 1 })
    setTimeout(() => {
      if (this.activeId === tab.id) this.layout()
    }, RESYNC_DELAY_MS)
  }

  /** Places the active tab: the page area, or the whole window while its page is fullscreen. */
  private layout(): void {
    if (this.window.isDestroyed()) return
    if (this.overview) return this.layoutOverview(this.overview)
    const tab = this.activeId !== null ? this.tabs.get(this.activeId) : undefined
    if (!tab) return
    if (this.fullscreenId === tab.id) {
      const [width, height] = this.window.getContentSize()
      tab.view.setBounds({ x: 0, y: 0, width, height })
    } else {
      tab.view.setBounds(this.bounds)
    }
  }

  /** Reopens the most recently closed tab where it was (Cmd+Shift+T). */
  reopenClosed(): void {
    const last = this.closed.pop()
    if (last) this.create(last.url, last.index, { pinned: last.pinned })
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
    if (bounds.width > 0) this.pageWidth = bounds.width
    this.layout()
  }

  /**
   * Starts, moves or ends the all-tabs overview (from the UI, so checked here): a list of cards
   * shows those tabs live, `null` puts the active tab back in the page area.
   */
  setOverview(input: unknown): void {
    if (input === null || input === undefined) {
      if (this.overview) this.endOverview()
      return
    }
    if (!Array.isArray(input)) return
    const cells = new Map<number, Bounds>()
    for (const cell of input.slice(0, MAX_LIVE_OVERVIEW) as Partial<OverviewCell>[]) {
      const { id, x, y, width, height } = cell ?? {}
      if (typeof id !== 'number' || !this.tabs.has(id)) continue
      const n = [x, y, width, height]
      if (!n.every((v) => typeof v === 'number' && Number.isFinite(v))) continue
      const [cx, cy, cw, ch] = (n as number[]).map(Math.round)
      if (cw < 1 || ch < 1) continue
      cells.set(id, { x: cx, y: cy, width: cw, height: ch })
    }
    // A page must not stay in fullscreen behind the overview.
    this.exitFullscreenTab()
    this.overview = cells
    this.layout()
  }

  get overviewOpen(): boolean {
    return this.overview !== null
  }

  /** Places every live overview page in its card and takes the others off the window. */
  private layoutOverview(cells: Map<number, Bounds>): void {
    const content = this.window.contentView
    const attached = new Set(content.children)
    // Pages scale from the size they have as a tab, so a card looks like the tab, only smaller.
    const fullWidth = this.pageWidth || this.window.getContentSize()[0]
    // Remember every card's zoom before scaling any: scaling one page scales its whole site.
    for (const id of cells.keys()) {
      const tab = this.tabs.get(id)
      if (tab) this.saveZoom(tab)
    }
    for (const tab of this.tabs.values()) {
      const cell = cells.get(tab.id)
      if (!cell) {
        if (attached.has(tab.view)) content.removeChildView(tab.view)
        continue
      }
      if (!attached.has(tab.view)) content.addChildView(tab.view)
      tab.view.setBounds(cell)
      this.scaleForOverview(tab, Math.min(1, Math.max(MIN_ZOOM, cell.width / Math.max(1, fullWidth))))
    }
  }

  /** Back from the overview: every page gets its zoom back and only the active tab stays on the window. */
  private endOverview(): void {
    this.overview = null
    const content = this.window.contentView
    const attached = new Set(content.children)
    for (const tab of this.tabs.values()) {
      this.restoreZoom(tab)
      if (tab.id !== this.activeId && attached.has(tab.view)) content.removeChildView(tab.view)
    }
    this.overviewZoom.clear()
    const active = this.activeId !== null ? this.tabs.get(this.activeId) : undefined
    if (active && !attached.has(active.view)) content.addChildView(active.view)
    this.layout()
  }

  /** Remembers the user's own zoom of the tab's site, once (Chromium shares it between the site's tabs). */
  private saveZoom(tab: Tab): void {
    const wc = tab.wc
    if (wc.isDestroyed() || tab.navigating) return
    const site = zoomSite(tab)
    if (site !== null && !this.overviewZoom.has(site)) this.overviewZoom.set(site, wc.getZoomFactor())
  }

  private scaleForOverview(tab: Tab, factor: number): void {
    const wc = tab.wc
    if (wc.isDestroyed() || tab.navigating) return
    this.saveZoom(tab)
    if (zoomSite(tab) === null) return
    if (Math.abs(wc.getZoomFactor() - factor) > 0.001) wc.setZoomFactor(factor)
  }

  private restoreZoom(tab: Tab): void {
    const wc = tab.wc
    if (wc.isDestroyed()) return
    const site = zoomSite(tab)
    const saved = site === null ? undefined : this.overviewZoom.get(site)
    if (saved !== undefined && Math.abs(wc.getZoomFactor() - saved) > 0.001) wc.setZoomFactor(saved)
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
    if (isIncognito(wc) || isNewTabUrl(wc.getURL())) return null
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
    const pages = [...this.tabs.values()]
    if (this.overview) pages.forEach((tab) => this.restoreZoom(tab))
    this.overview = null
    this.tabs.clear()
    for (const tab of pages) {
      if (!tab.wc.isDestroyed()) tab.wc.close()
    }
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

  /** The tab showing `wc`, if it is one of this window's tabs. */
  idOf(wc: WebContents): number | undefined {
    for (const tab of this.tabs.values()) if (tab.wc === wc) return tab.id
    return undefined
  }

  webContentsOf(id: number): WebContents | undefined {
    return this.tabs.get(id)?.view.webContents
  }

  getState(): TabsState {
    return {
      activeId: this.activeId,
      incognito: isIncognito(this.session),
      tabs: this.order.map((id) => this.toInfo(this.tabs.get(id)!))
    }
  }

  private toInfo(tab: Tab): TabInfo {
    const wc = tab.view.webContents
    const isNewTab = !tab.loadError && (isNewTabUrl(wc.getURL()) || wc.getURL() === '')
    return {
      id: tab.id,
      url: isNewTab ? '' : (tab.loadError?.url ?? wc.getURL()),
      title: isNewTab ? t('common.newTab') : wc.getTitle() || wc.getURL(),
      isNewTab,
      favicon: tab.favicon,
      loadError: tab.loadError,
      isLoading: wc.isLoading(),
      canGoBack: wc.navigationHistory.canGoBack(),
      canGoForward: wc.navigationHistory.canGoForward(),
      pinned: tab.pinned
    }
  }

  /** Sends the state again (the UI language changed, and with it the new-tab title). */
  refreshState(): void {
    this.emitState()
  }

  private emitState(): void {
    if (this.window.isDestroyed()) return
    const state = this.getState()
    this.onState(state)
    if (this.onPinnedChange && !isIncognito(this.session)) {
      const pinned = JSON.stringify(state.tabs.filter((t) => t.pinned).map((t) => t.url))
      if (pinned !== this.lastPinned) {
        this.lastPinned = pinned
        this.onPinnedChange(JSON.parse(pinned))
      }
    }
  }
}

/**
 * Chromium keeps one zoom for all error pages (they are chrome-error://chromewebdata documents),
 * apart from the zoom of the site that failed. Not a host name, so it can't clash with one.
 */
const ERROR_PAGE_SITE = 'chrome-error://chromewebdata'

/** The zoom key of what the tab shows now: its error page, or its site. */
function zoomSite(tab: Tab): string | null {
  return tab.loadError ? ERROR_PAGE_SITE : urlZoomSite(tab.wc.getURL())
}

/**
 * What Chromium keys page zoom by (`net::GetHostOrSpecFromURL`): the host name without port or
 * scheme, so localhost:3000 and localhost:5173 (and http/https) share one zoom; the whole URL
 * for URLs without a host (file:, about:blank, data:).
 */
function urlZoomSite(url: string): string | null {
  if (!url) return null
  try {
    const host = new URL(url).hostname.replace(/\.$/, '')
    return host || url
  } catch {
    return null
  }
}
