import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Bookmark } from '@shared/types'

/** Favicons above this size (long `data:` URLs) aren't worth keeping in the file. */
const MAX_FAVICON_LENGTH = 8_000

/** Reads a JSON file from the app-data folder; `fallback` when missing or unreadable. */
export function readJson<T>(path: string, fallback: T): T {
  try {
    if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch (err) {
    console.warn(`[store] ignoring unreadable ${path}:`, err)
  }
  return fallback
}

/** Writes through a temp file, so a crash mid-write can't leave half a file behind. */
export function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2))
  renameSync(tmp, path)
}

/**
 * The user's bookmarks, kept in `<userData>/bookmarks.json` (outside the project, like settings).
 * Shared by every window; `onChange` fires after each change so the UI can redraw.
 */
export class BookmarkStore {
  private items: Bookmark[]

  constructor(
    private readonly onChange: (bookmarks: Bookmark[]) => void,
    private readonly path = join(app.getPath('userData'), 'bookmarks.json')
  ) {
    const saved = readJson<unknown>(this.path, [])
    this.items = Array.isArray(saved) ? saved.filter(isBookmark) : []
  }

  list(): Bookmark[] {
    return [...this.items]
  }

  get(id: string): Bookmark | undefined {
    return this.items.find((b) => b.id === id)
  }

  has(url: string): boolean {
    return this.items.some((b) => b.url === url)
  }

  /** Saves the page, or removes every bookmark of that URL if it is already saved. */
  toggle(page: { url: string; title: string; favicon?: string }): void {
    if (!page.url) return
    if (this.has(page.url)) {
      this.items = this.items.filter((b) => b.url !== page.url)
    } else {
      const favicon = page.favicon && page.favicon.length <= MAX_FAVICON_LENGTH ? page.favicon : undefined
      this.items.push({ id: randomUUID(), url: page.url, title: page.title.trim() || page.url, favicon })
    }
    this.save()
  }

  rename(id: string, title: string): void {
    const bookmark = this.get(id)
    const next = title.trim()
    if (!bookmark || !next || next === bookmark.title) return
    bookmark.title = next
    this.save()
  }

  remove(id: string): void {
    const before = this.items.length
    this.items = this.items.filter((b) => b.id !== id)
    if (this.items.length !== before) this.save()
  }

  private save(): void {
    try {
      writeJson(this.path, this.items)
    } catch (err) {
      console.warn(`[bookmarks] could not save ${this.path}:`, err)
    }
    this.onChange(this.list())
  }
}

function isBookmark(value: unknown): value is Bookmark {
  const b = value as Bookmark
  return !!b && typeof b.id === 'string' && typeof b.url === 'string' && typeof b.title === 'string'
}
