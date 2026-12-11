import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isBookmarkFolder, type Bookmark, type BookmarkFolder, type BookmarkNode } from '@shared/types'
import { t } from './i18n'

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

/** Longest folder or bookmark name kept. */
const MAX_TITLE_LENGTH = 200

/**
 * The user's bookmarks and folders, kept in `<userData>/bookmarks.json` (outside the project, like
 * settings) as one flat list: see `BookmarkNode`. A file from before folders (bookmarks only) is
 * the same format with no folders, so it reads as is; an older app reading a newer file drops the
 * folders and shows their bookmarks on the bar.
 * Shared by every window; `onChange` fires after each change so the UI can redraw.
 */
export class BookmarkStore {
  private items: BookmarkNode[]

  constructor(
    private readonly onChange: (bookmarks: BookmarkNode[]) => void,
    private readonly path = join(app.getPath('userData'), 'bookmarks.json')
  ) {
    const saved = readJson<unknown>(this.path, [])
    this.items = Array.isArray(saved) ? normalize(saved) : []
  }

  list(): BookmarkNode[] {
    return this.items.map((node) => ({ ...node }))
  }

  get(id: string): BookmarkNode | undefined {
    return this.items.find((b) => b.id === id)
  }

  /** The folders on the bar, in bar order. */
  folders(): BookmarkFolder[] {
    return this.items.filter(isBookmarkFolder)
  }

  /** The bookmarks in a folder, in order. */
  children(folderId: string): Bookmark[] {
    return this.items.filter((b): b is Bookmark => !isBookmarkFolder(b) && b.folderId === folderId)
  }

  has(url: string): boolean {
    return this.items.some((b) => !isBookmarkFolder(b) && b.url === url)
  }

  /**
   * Saves the page at the end of the bar, or removes every bookmark of that URL (in folders too)
   * if it is already saved.
   */
  toggle(page: { url: string; title: string; favicon?: string }): void {
    if (!page.url) return
    if (this.has(page.url)) {
      this.items = this.items.filter((b) => isBookmarkFolder(b) || b.url !== page.url)
    } else {
      const favicon = page.favicon && page.favicon.length <= MAX_FAVICON_LENGTH ? page.favicon : undefined
      this.items.push({ id: randomUUID(), url: page.url, title: cleanTitle(page.title) || page.url, favicon })
    }
    this.save()
  }

  /** Renames a bookmark or a folder. */
  rename(id: string, title: string): void {
    const node = this.get(id)
    const next = cleanTitle(title)
    if (!node || !next || next === node.title) return
    node.title = next
    this.save()
  }

  /** Removes a bookmark. Removing a folder keeps its bookmarks (see `removeFolder`). */
  remove(id: string): void {
    const node = this.get(id)
    if (!node) return
    if (isBookmarkFolder(node)) return this.removeFolder(id, false)
    this.items = this.items.filter((b) => b.id !== id)
    this.save()
  }

  /**
   * Removes a folder. Its bookmarks are removed with it when `withBookmarks`, otherwise they go
   * back to the bar where the folder was, in the same order.
   */
  removeFolder(id: string, withBookmarks: boolean): void {
    const index = this.items.findIndex((b) => b.id === id)
    if (index < 0 || !isBookmarkFolder(this.items[index])) return
    const children = new Set<BookmarkNode>(this.children(id))
    const next: BookmarkNode[] = []
    for (const node of this.items) {
      if (node.id === id) {
        if (!withBookmarks) for (const child of children) next.push(withoutFolder(child as Bookmark))
      } else if (!children.has(node)) {
        next.push(node)
      }
    }
    this.items = next
    this.save()
  }

  /** Adds a folder to the bar before `beforeId` (a bar entry; anything else means the end). */
  createFolder(title: string, beforeId: string | null): string | null {
    const name = cleanTitle(title) || t('bookmarks.newFolderName')
    const folder: BookmarkFolder = { id: randomUUID(), kind: 'folder', title: name }
    const before = beforeId ? this.items.findIndex((b) => b.id === beforeId && !parentOf(b)) : -1
    if (before < 0) this.items.push(folder)
    else this.items.splice(before, 0, folder)
    this.save()
    return folder.id
  }

  /**
   * Moves a bookmark or folder into `folderId` (null: the bar), before its sibling `beforeId`
   * (null, or not a sibling there: at the end). Folders stay on the bar; there is no nesting.
   */
  move(id: string, folderId: string | null, beforeId: string | null): void {
    const node = this.get(id)
    if (!node || id === beforeId) return
    if (folderId !== null) {
      const folder = this.get(folderId)
      if (!folder || !isBookmarkFolder(folder) || isBookmarkFolder(node)) return
    }
    const target = folderId ?? undefined
    const rest = this.items.filter((b) => b !== node)
    const moved: BookmarkNode = isBookmarkFolder(node)
      ? node
      : target
        ? { ...withoutFolder(node), folderId: target }
        : withoutFolder(node)
    let at = beforeId ? rest.findIndex((b) => b.id === beforeId && parentOf(b) === target) : -1
    if (at < 0) {
      // At the end of that folder: right after its last bookmark (or the folder itself), so the
      // file keeps a folder's bookmarks next to it. At the end of the bar: the end of the list.
      if (target) {
        at = 0
        rest.forEach((b, i) => {
          if (b.id === target || parentOf(b) === target) at = i + 1
        })
      } else {
        at = rest.length
      }
    }
    rest.splice(at, 0, moved)
    const unchanged = parentOf(node) === target && rest.every((b, i) => (b === moved ? node : b) === this.items[i])
    if (unchanged) return
    this.items = rest
    this.save()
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

function withoutFolder({ folderId: _folder, ...bookmark }: Bookmark): Bookmark {
  return bookmark
}

function parentOf(node: BookmarkNode): string | undefined {
  return isBookmarkFolder(node) ? undefined : node.folderId
}

function cleanTitle(title: unknown): string {
  return typeof title === 'string' ? title.trim().slice(0, MAX_TITLE_LENGTH) : ''
}

/** Keeps well-formed entries; a bookmark whose folder is missing goes back to the bar. */
function normalize(saved: unknown[]): BookmarkNode[] {
  const folders = new Set<string>()
  const nodes: BookmarkNode[] = []
  for (const value of saved) {
    const f = value as BookmarkFolder
    if (f && f.kind === 'folder' && typeof f.id === 'string' && typeof f.title === 'string') {
      folders.add(f.id)
      nodes.push({ id: f.id, kind: 'folder', title: f.title })
    } else if (isBookmark(value)) {
      const { id, url, title, favicon, folderId } = value
      nodes.push({ id, url, title, ...(typeof favicon === 'string' && { favicon }), ...(typeof folderId === 'string' && { folderId }) })
    }
  }
  for (const node of nodes) {
    if (!isBookmarkFolder(node) && node.folderId && !folders.has(node.folderId)) delete node.folderId
  }
  return nodes
}

function isBookmark(value: unknown): value is Bookmark {
  const b = value as Bookmark
  return !!b && typeof b.id === 'string' && typeof b.url === 'string' && typeof b.title === 'string'
}
