import { app, BrowserWindow, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { HISTORY_IPC, type HistoryEntry, type HistoryOpenMode, type HistoryPage, type HistoryQuery } from '@shared/history'
import { readJson } from './bookmarks'
import { isIncognito } from './incognito'
import { handle } from './security'
import type { TabManager } from './tabs'

/** Oldest visits are dropped past this many entries... */
const MAX_ENTRIES = 10_000
/** ...or once they are older than this. */
const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000
/** Only small favicons (an http URL, a tiny data: URL) are worth keeping per entry. */
const MAX_FAVICON_LENGTH = 2_048
const MAX_TITLE_LENGTH = 500
const MAX_URL_LENGTH = 4_096
/** Batches writes: a page load records a visit, then its title and icon, in quick succession. */
const SAVE_DELAY_MS = 1_000
/**
 * A navigation that replaces the tab's current history entry this soon after the last visit was
 * recorded is a script or meta-refresh redirect: it takes over that visit instead of adding one.
 */
const CLIENT_REDIRECT_MS = 5_000
const DEFAULT_PAGE = 200
const MAX_PAGE = 1_000

/** Pages served by the app itself (the dev server's new-tab page); file: is excluded by scheme. */
const APP_ORIGIN = (() => {
  try {
    return process.env.ELECTRON_RENDERER_URL ? new URL(process.env.ELECTRON_RENDERER_URL).origin : null
  } catch {
    return null
  }
})()

/**
 * Whether a main-frame URL belongs in the history: web pages only. about:blank, data:, devtools:,
 * view-source:, file: (the bundled new-tab page), chrome: error pages and the like are left out.
 */
export function isRecordable(url: string): boolean {
  if (!url || url.length > MAX_URL_LENGTH) return false
  try {
    const u = new URL(url)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false
    return u.origin !== APP_ORIGIN
  } catch {
    return false
  }
}

/** The URL without its #fragment: jumping within a page isn't a new visit. */
function pageKey(url: string): string {
  const hash = url.indexOf('#')
  return hash === -1 ? url : url.slice(0, hash)
}

/** What a tab last recorded, to tell reloads and client redirects from new visits. */
interface TabVisit {
  entry: HistoryEntry
  index: number
  length: number
  at: number
}

/**
 * Visited pages, kept in `<userData>/history.json` (oldest first). Shared by every window.
 * Lookups (`query`, `suggest`) are kept separate from recording so the address bar can use them later.
 */
export class HistoryStore {
  private items: HistoryEntry[]
  private saveTimer: ReturnType<typeof setTimeout> | null = null
  private readonly tracked = new WeakSet<WebContents>()

  constructor(
    private readonly onChange: () => void,
    private readonly path = join(app.getPath('userData'), 'history.json')
  ) {
    const saved = readJson<unknown>(this.path, [])
    this.items = Array.isArray(saved) ? saved.filter(isEntry) : []
    this.items.sort((a, b) => a.visitedAt - b.visitedAt)
    this.prune()
  }

  // ---- lookups ----

  /** Matching entries, newest first. */
  query({ text, offset = 0, limit = DEFAULT_PAGE }: HistoryQuery = {}): HistoryPage {
    const q = typeof text === 'string' ? text.trim().toLowerCase() : ''
    const start = Math.max(0, Math.floor(Number(offset) || 0))
    const count = Math.min(MAX_PAGE, Math.max(1, Math.floor(Number(limit) || DEFAULT_PAGE)))
    const entries: HistoryEntry[] = []
    let skipped = 0
    for (let i = this.items.length - 1; i >= 0; i--) {
      const e = this.items[i]
      if (q && !e.title.toLowerCase().includes(q) && !e.url.toLowerCase().includes(q)) continue
      if (skipped < start) {
        skipped++
        continue
      }
      if (entries.length === count) return { entries, hasMore: true }
      entries.push({ ...e })
    }
    return { entries, hasMore: false }
  }

  /**
   * Distinct pages for address-bar suggestions: URL or title contains `text`, most visited first
   * (ties: most recent). Not used by the UI yet.
   */
  suggest(text: string, limit = 8): { url: string; title: string; favicon?: string; visits: number; lastVisitedAt: number }[] {
    const q = text.trim().toLowerCase()
    if (!q) return []
    const byUrl = new Map<string, { url: string; title: string; favicon?: string; visits: number; lastVisitedAt: number }>()
    for (let i = this.items.length - 1; i >= 0; i--) {
      const e = this.items[i]
      const seen = byUrl.get(e.url)
      if (seen) {
        seen.visits++
        continue
      }
      if (!e.url.toLowerCase().includes(q) && !e.title.toLowerCase().includes(q)) continue
      byUrl.set(e.url, { url: e.url, title: e.title, favicon: e.favicon, visits: 1, lastVisitedAt: e.visitedAt })
    }
    return [...byUrl.values()]
      .sort((a, b) => b.visits - a.visits || b.lastVisitedAt - a.lastVisitedAt)
      .slice(0, limit)
  }

  // ---- removal ----

  remove(ids: string[]): void {
    const drop = new Set(ids.filter((id) => typeof id === 'string'))
    this.replace(this.items.filter((e) => !drop.has(e.id)))
  }

  removeRange(from: number, to: number): void {
    if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to) return
    this.replace(this.items.filter((e) => e.visitedAt < from || e.visitedAt >= to))
  }

  clear(): void {
    this.replace([])
  }

  private replace(next: HistoryEntry[]): void {
    if (next.length === this.items.length) return
    this.items = next
    this.changed()
  }

  // ---- recording ----

  /**
   * Records the main-frame pages a tab shows. Each committed navigation is a visit, except:
   * reloads and same-page (#fragment) moves refresh the tab's last visit; a script/meta redirect
   * right after a visit replaces it; server redirects never commit their intermediate URLs; error
   * pages and non-web URLs are skipped. Sessions that aren't persisted (private windows) record nothing.
   */
  track(wc: WebContents): void {
    if (isIncognito(wc) || this.tracked.has(wc) || !wc.session.isPersistent()) return
    this.tracked.add(wc)
    let last: TabVisit | null = null
    /**
     * The tab's icon and the origin of the page that reported it. Chromium sends
     * page-favicon-updated only when the icon changes, so a same-site page with the same icon
     * (next page, back, a JS redirect's landing page, a 404) never reports one: it inherits this.
     */
    let icon: { url: string; origin: string } | null = null
    const iconFor = (url: string): string | undefined =>
      icon && icon.origin === originOf(url) ? icon.url : undefined

    const commit = (url: string): void => {
      if (!isRecordable(url)) return
      const now = Date.now()
      const index = wc.navigationHistory.getActiveIndex()
      const length = wc.navigationHistory.length()
      const title = cleanTitle(wc.getTitle(), url)
      const current = last && this.items.includes(last.entry) ? last : null
      if (current && pageKey(current.entry.url) === pageKey(url)) {
        // Reload, or a move within the page: the same visit, now.
        this.touch(current.entry, now)
      } else if (current && index === current.index && length === current.length && now - current.at < CLIENT_REDIRECT_MS) {
        // location.replace()/meta refresh straight after the visit: it was a hop, not a page the user saw.
        Object.assign(current.entry, { url, title, favicon: iconFor(url) })
        this.touch(current.entry, now)
      } else {
        const newest = this.items[this.items.length - 1]
        if (newest && newest.url === url) {
          // The same page again right away (another tab, a duplicate commit): one visit.
          this.touch(newest, now)
          last = { entry: newest, index, length, at: now }
          return
        }
        const entry: HistoryEntry = { id: randomUUID(), url, title, favicon: iconFor(url), visitedAt: now }
        this.items.push(entry)
        this.prune()
        this.changed()
        last = { entry, index, length, at: now }
        return
      }
      last = { entry: current.entry, index, length, at: now }
    }

    wc.on('did-navigate', (_e, url, httpResponseCode) => {
      // Error pages (no response: DNS failure, offline, aborted) commit too; they aren't visits.
      if (httpResponseCode <= 0) return
      commit(url)
    })
    wc.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (isMainFrame) commit(url)
    })
    wc.on('page-title-updated', (_e, title) => {
      const entry = this.currentEntry(last, wc)
      const next = cleanTitle(title, entry?.url ?? '')
      if (entry && next !== entry.title) {
        entry.title = next
        this.changed()
      }
    })
    wc.on('page-favicon-updated', (_e, favicons) => {
      const next = favicons[0]
      if (!next || next.length > MAX_FAVICON_LENGTH || wc.isDestroyed()) return
      icon = { url: next, origin: originOf(wc.getURL()) }
      const entry = this.currentEntry(last, wc)
      if (entry && next !== entry.favicon) {
        entry.favicon = next
        this.changed()
      }
    })
  }

  /** The tab's last visit, if it is still in the history and still the page the tab shows. */
  private currentEntry(last: TabVisit | null, wc: WebContents): HistoryEntry | null {
    if (!last || wc.isDestroyed() || !this.items.includes(last.entry)) return null
    return pageKey(last.entry.url) === pageKey(wc.getURL()) ? last.entry : null
  }

  /** Moves a visit to now (the end of the list). */
  private touch(entry: HistoryEntry, now: number): void {
    entry.visitedAt = now
    const i = this.items.indexOf(entry)
    if (i !== -1 && i !== this.items.length - 1) {
      this.items.splice(i, 1)
      this.items.push(entry)
    }
    this.changed()
  }

  private prune(): void {
    const cutoff = Date.now() - MAX_AGE_MS
    let drop = 0
    while (drop < this.items.length && this.items[drop].visitedAt < cutoff) drop++
    drop = Math.max(drop, this.items.length - MAX_ENTRIES)
    if (drop > 0) this.items.splice(0, drop)
  }

  // ---- persistence ----

  private changed(): void {
    if (!this.saveTimer) this.saveTimer = setTimeout(() => this.flush(), SAVE_DELAY_MS)
    this.onChange()
  }

  /** Writes pending changes now (also on quit). */
  flush(): boolean {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    try {
      // Through a temp file like writeJson (bookmarks.ts), but compact: this file can hold thousands of entries.
      mkdirSync(dirname(this.path), { recursive: true })
      const tmp = `${this.path}.tmp`
      writeFileSync(tmp, JSON.stringify(this.items))
      renameSync(tmp, this.path)
      return true
    } catch (err) {
      console.warn(`[history] could not save ${this.path}:`, err)
      return false
    }
  }
}

function originOf(url: string): string {
  try {
    return new URL(url).origin
  } catch {
    return ''
  }
}

function cleanTitle(title: string, url: string): string {
  const t = (title || '').trim().slice(0, MAX_TITLE_LENGTH)
  // Until the page sets one, Electron reports the URL (without the scheme) as the title.
  if (!t || url.endsWith(t) || url.replace(/^https?:\/\//, '') === t) return ''
  return t
}

function isEntry(value: unknown): value is HistoryEntry {
  const e = value as HistoryEntry
  return (
    !!e &&
    typeof e.id === 'string' &&
    typeof e.url === 'string' &&
    typeof e.title === 'string' &&
    typeof e.visitedAt === 'number' &&
    Number.isFinite(e.visitedAt) &&
    isRecordable(e.url)
  )
}

/** Notifies every UI window (throttled: many tabs loading at once mustn't flood the renderer). */
function broadcaster(): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  return () => {
    timer ??= setTimeout(() => {
      timer = null
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.webContents.isDestroyed() && !isIncognito(win.webContents)) win.webContents.send(HISTORY_IPC.changed)
      }
    }, 300)
  }
}

let store: HistoryStore | null = null

/** The history store (created on first use, after `app` is ready). */
export function getHistory(): HistoryStore {
  if (!store) {
    store = new HistoryStore(broadcaster())
  }
  return store
}

export function flushHistory(): boolean {
  return store?.flush() ?? true
}

/** History IPC for the UI page. `getTabs` gives the current window's tabs (for opening entries). */
export function registerHistoryIpc(getTabs: (sender: WebContents) => TabManager | undefined): void {
  const history = getHistory()
  handle(HISTORY_IPC.query, (e, query: HistoryQuery) => {
    if (isIncognito(e.sender)) return { entries: [], hasMore: false }
    return history.query(query && typeof query === 'object' ? query : {})
  })
  handle(HISTORY_IPC.open, (e, url: string, mode: HistoryOpenMode) => {
    if (isIncognito(e.sender)) return
    const tabs = getTabs(e.sender)
    if (!tabs || typeof url !== 'string' || !isRecordable(url)) return
    const active = tabs.activeTabId
    if (mode === 'new-tab' || active == null) tabs.create(url, undefined, { activate: active == null })
    else tabs.navigate(active, url)
  })
  handle(HISTORY_IPC.remove, (e, ids: string[]) => {
    if (!isIncognito(e.sender) && Array.isArray(ids)) history.remove(ids)
  })
  handle(HISTORY_IPC.removeRange, (e, from: number, to: number) => {
    if (!isIncognito(e.sender)) history.removeRange(Number(from), Number(to))
  })
  handle(HISTORY_IPC.clear, (e) => {
    if (!isIncognito(e.sender)) history.clear()
  })
}
