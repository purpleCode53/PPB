import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { basename, extname, isAbsolute, join, normalize } from 'node:path'
import { app, BrowserWindow, dialog, session, shell, type DownloadItem } from 'electron'
import { DOWNLOAD_IPC, type DownloadEntry, type DownloadOpenResult, type DownloadState } from '@shared/downloads'
import { readJson, writeJson } from './bookmarks'
import { isIncognito } from './incognito'
import { handle } from './security'
import { t } from './i18n'

/**
 * Download history: every download the tabs start, kept in `<userData>/downloads.json`.
 *
 * - Where a file goes is still decided by Electron's save dialog (PPB's "allow this download?"
 *   step); this only records what happens: start, progress, completed / cancelled / failed.
 * - The UI refers to entries by id only. Paths are never taken from the renderer, and the stored
 *   path is checked again (absolute, normalized, an existing regular file) before it is opened or
 *   shown, so a tampered downloads.json can't be used to open something arbitrary.
 * - Opening a file that can run a program (.app, .exe, .sh, an executable bit, ...) asks first.
 */

/** Oldest finished entries beyond this are dropped. */
const MAX_ENTRIES = 300
/** Longer source URLs (huge data: URLs) are cut short in the record and can't be retried. */
const MAX_URL = 4096
const MAX_PATH = 4096
const MAX_NAME = 1024
/** Progress reaches the UI at most this often, and the disk this often. */
const UI_THROTTLE_MS = 250
const DISK_THROTTLE_MS = 2000

/** Opening these runs a program or installs something, so "열기" asks first. */
const EXECUTABLE_EXTENSIONS = new Set([
  // macOS
  'app', 'command', 'tool', 'terminal', 'dmg', 'pkg', 'mpkg', 'workflow', 'action', 'scpt', 'scptd',
  'applescript', 'osax', 'prefpane', 'kext', 'webloc', 'inetloc', 'fileloc', 'mobileconfig',
  // shell and scripts
  'sh', 'bash', 'zsh', 'csh', 'ksh', 'tcsh', 'fish', 'py', 'pyc', 'pyw', 'pl', 'rb', 'php', 'jar', 'class',
  // Windows
  'exe', 'msi', 'msix', 'msixbundle', 'msp', 'appx', 'appxbundle', 'bat', 'cmd', 'com', 'scr', 'pif',
  'cpl', 'msc', 'ps1', 'psm1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'hta', 'lnk', 'reg', 'inf',
  'url', 'gadget', 'application', 'appref-ms', 'settingcontent-ms',
  // Linux
  // (.run/.bin installers need an executable bit, which isExecutable checks too)
  'appimage', 'deb', 'rpm', 'desktop', 'flatpak', 'flatpakref', 'snap'
])

const STATES: readonly DownloadState[] = ['progressing', 'completed', 'cancelled', 'interrupted']

const storePath = (): string => join(app.getPath('userData'), 'downloads.json')

let entries: DownloadEntry[] = []
/** Downloads running in this session, by entry id. */
const live = new Map<string, DownloadItem>()

let quitting = false
let initialized = false
let uiTimer: NodeJS.Timeout | null = null
let diskTimer: NodeJS.Timeout | null = null

/** Call once after `app.whenReady()`. */
export function registerDownloads(): void {
  entries = load()
  initialized = true
  // Private partitions use Electron's download dialog without registering any record listeners.
  const regular = session.defaultSession
  regular.on('will-download', (_event, item, contents) => {
    const source = contents?.session ?? regular
    if (quitting) item.cancel()
    else if (!isIncognito(source)) track(item)
  })

  handle(DOWNLOAD_IPC.list, (e) => isIncognito(e.sender) ? [] : list())
  handle(DOWNLOAD_IPC.open, (e, id: unknown) => {
    if (!isIncognito(e.sender)) return open(BrowserWindow.fromWebContents(e.sender), id)
    return 'missing' satisfies DownloadOpenResult
  })
  handle(DOWNLOAD_IPC.reveal, (e, id: unknown) => !isIncognito(e.sender) && reveal(id))
  handle(DOWNLOAD_IPC.cancel, (e, id: unknown) => {
    if (!isIncognito(e.sender) && typeof id === 'string') live.get(id)?.cancel()
  })
  handle(DOWNLOAD_IPC.retry, (e, id: unknown) => !isIncognito(e.sender) && retry(e.sender, id))
  handle(DOWNLOAD_IPC.remove, (e, id: unknown) => {
    if (!isIncognito(e.sender)) remove(id)
  })
  handle(DOWNLOAD_IPC.clear, (e) => {
    if (isIncognito(e.sender)) return
    for (const entry of entries) if (entry.state !== 'progressing') stopLive(entry.id)
    entries = entries.filter((x) => x.state === 'progressing')
    changed(true)
  })
}

/** Records interrupted downloads before Electron tears down its session. */
export function flushDownloads(): boolean {
  if (!initialized) return true
  quitting = true
  for (const entry of entries) {
    if (entry.state !== 'progressing') continue
    finish(entry, 'interrupted')
    live.get(entry.id)?.cancel()
  }
  return save()
}

// ---- recording ----

function track(item: DownloadItem): void {
  const url = item.getURL()
  const entry: DownloadEntry = {
    id: randomUUID(),
    fileName: clip(item.getFilename(), MAX_NAME) || 'download',
    url: url.length > MAX_URL ? `${url.slice(0, 200)}…` : url,
    savePath: '',
    totalBytes: item.getTotalBytes(),
    receivedBytes: 0,
    startedAt: Date.now(),
    state: 'progressing'
  }
  live.set(entry.id, item)
  entries.unshift(entry)
  trim()
  changed(true)

  const sync = (): void => {
    const path = item.getSavePath()
    if (path && path !== entry.savePath) {
      entry.savePath = path
      entry.fileName = clip(basename(path), MAX_NAME)
    }
    entry.receivedBytes = item.getReceivedBytes()
    entry.totalBytes = item.getTotalBytes()
    entry.paused = item.isPaused() || undefined
  }

  item.on('updated', (_event, state) => {
    if (quitting) return
    sync()
    // A dropped connection: Chromium keeps the item so it can be resumed (다시 시도), but for the
    // user it has failed. It goes back to 'progressing' if it is resumed.
    if (state === 'interrupted' && entry.state !== 'interrupted') {
      finish(entry, 'interrupted')
      return changed(true)
    }
    if (state === 'progressing' && entry.state === 'interrupted') {
      entry.state = 'progressing'
      delete entry.endedAt
      return changed(true)
    }
    changed(false)
  })
  item.once('done', (_event, state) => {
    live.delete(entry.id)
    if (quitting) return
    sync()
    // Cancelled in the save dialog: nothing was downloaded, so there's nothing to keep.
    if (state === 'cancelled' && !entry.savePath) {
      entries = entries.filter((x) => x !== entry)
      changed(true)
      return
    }
    finish(entry, state)
    changed(true)
  })
}

function finish(entry: DownloadEntry, state: DownloadState): void {
  entry.state = state
  entry.endedAt = Date.now()
  delete entry.paused
}

/**
 * Keeps at most MAX_ENTRIES. Running (or resumable) downloads are never dropped but count toward
 * the limit, so finished entries make room, oldest first (the list is newest first).
 */
function trim(): void {
  if (entries.length <= MAX_ENTRIES) return
  const kept = (x: DownloadEntry): boolean => x.state === 'progressing' || live.has(x.id)
  let room = Math.max(0, MAX_ENTRIES - entries.filter(kept).length)
  entries = entries.filter((x) => kept(x) || room-- > 0)
}

/** Tells the UI windows (now or soon) and writes the file (now or soon). */
function changed(important: boolean): void {
  if (important) {
    if (uiTimer) clearTimeout(uiTimer)
    uiTimer = null
    broadcast()
    save()
    return
  }
  uiTimer ??= setTimeout(() => {
    uiTimer = null
    broadcast()
  }, UI_THROTTLE_MS)
  diskTimer ??= setTimeout(save, DISK_THROTTLE_MS)
}

function broadcast(): void {
  const list_ = list()
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && !isIncognito(win.webContents)) win.webContents.send(DOWNLOAD_IPC.changed, list_)
  }
}

function save(): boolean {
  if (diskTimer) clearTimeout(diskTimer)
  diskTimer = null
  try {
    writeJson(storePath(), { version: 1, entries })
    return true
  } catch (err) {
    console.warn('[downloads] could not save the history:', err)
    return false
  }
}

function load(): DownloadEntry[] {
  const file = readJson<{ entries?: unknown }>(storePath(), {})
  const list_ = Array.isArray(file?.entries) ? file.entries : []
  const out: DownloadEntry[] = []
  for (const raw of list_) {
    const entry = sanitize(raw)
    if (!entry || out.some((x) => x.id === entry.id)) continue
    // Left running by a crash: it can't be resumed in a new session.
    if (entry.state === 'progressing') finish(entry, 'interrupted')
    out.push(entry)
    if (out.length >= MAX_ENTRIES) break
  }
  return out
}

/** A stored entry with every field checked, or null. The file may have been edited by hand. */
function sanitize(raw: unknown): DownloadEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const str = (v: unknown, max: number): string | null => (typeof v === 'string' && v.length <= max ? v : null)
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
  const id = str(r.id, 100)
  const fileName = str(r.fileName, MAX_NAME)
  const url = str(r.url, MAX_URL + 10)
  const savePath = str(r.savePath, MAX_PATH)
  const totalBytes = num(r.totalBytes)
  const receivedBytes = num(r.receivedBytes)
  const startedAt = num(r.startedAt)
  const state = STATES.find((s) => s === r.state)
  if (!id || fileName === null || url === null || savePath === null) return null
  if (totalBytes === null || receivedBytes === null || startedAt === null || !state) return null
  const entry: DownloadEntry = { id, fileName, url, savePath, totalBytes, receivedBytes, startedAt, state }
  const endedAt = num(r.endedAt)
  if (endedAt !== null) entry.endedAt = endedAt
  return entry
}

// ---- reading and acting on entries (by id only) ----

function list(): DownloadEntry[] {
  return entries.map((entry) => {
    const path = entry.state === 'completed' ? checkedPath(entry) : null
    return {
      ...entry,
      exists: !!path,
      executable: path ? isExecutable(path) : isExecutableName(entry.fileName),
      canRetry:
        entry.state !== 'progressing' &&
        entry.state !== 'completed' &&
        (retryUrl(entry) !== null || !!live.get(entry.id)?.canResume())
    }
  })
}

function find(id: unknown): DownloadEntry | undefined {
  return typeof id === 'string' ? entries.find((x) => x.id === id) : undefined
}

/**
 * The entry's file, if it's safe to hand to the OS: an absolute, normalized path without control
 * characters that is an existing regular file (not a folder or a link). Null otherwise.
 */
function checkedPath(entry: DownloadEntry): string | null {
  const path = entry.savePath
  // eslint-disable-next-line no-control-regex
  if (!path || path.length > MAX_PATH || /[\u0000-\u001f]/.test(path)) return null
  if (!isAbsolute(path) || normalize(path) !== path) return null
  try {
    return lstatSync(path).isFile() ? path : null
  } catch {
    return null
  }
}

function isExecutableName(name: string): boolean {
  const ext = extname(name).slice(1).toLowerCase()
  return EXECUTABLE_EXTENSIONS.has(ext)
}

function isExecutable(path: string): boolean {
  if (isExecutableName(path)) return true
  if (process.platform === 'win32') return false
  try {
    return (lstatSync(path).mode & 0o111) !== 0
  } catch {
    return false
  }
}

async function open(win: BrowserWindow | null, id: unknown): Promise<DownloadOpenResult> {
  const entry = find(id)
  const path = entry && entry.state === 'completed' ? checkedPath(entry) : null
  if (!entry || !path) return 'missing'
  if (isExecutable(path)) {
    const options: Electron.MessageBoxOptions = {
      type: 'warning',
      buttons: [t('common.cancel'), t('common.open')],
      defaultId: 0,
      cancelId: 0,
      message: t('downloads.openExecutableQuestion', { name: basename(path) }),
      detail: t('downloads.openExecutableDetail', { url: clip(entry.url, 300), path })
    }
    const { response } = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options)
    if (response !== 1) return 'cancelled'
    // The file may have been swapped while the question was open.
    if (checkedPath(entry) !== path) return 'missing'
  }
  const error = await shell.openPath(path)
  return error ? { error } : 'opened'
}

function reveal(id: unknown): boolean {
  const entry = find(id)
  const path = entry && entry.state === 'completed' ? checkedPath(entry) : null
  if (!path) return false
  shell.showItemInFolder(path)
  return true
}

/** The URL to download again: http(s) only, and only if it was stored whole. */
function retryUrl(entry: DownloadEntry): string | null {
  if (entry.url.length > MAX_URL || entry.url.endsWith('…')) return null
  try {
    const u = new URL(entry.url)
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null
  } catch {
    return null
  }
}

function retry(sender: Electron.WebContents, id: unknown): boolean {
  const entry = find(id)
  if (!entry || entry.state === 'progressing' || entry.state === 'completed') return false
  const item = live.get(entry.id)
  if (item?.canResume()) {
    item.resume()
    return true
  }
  const url = retryUrl(entry)
  if (!url) return false
  stopLive(entry.id)
  // The new download gets a new entry (and goes through the save dialog again); this one is replaced.
  entries = entries.filter((x) => x !== entry)
  changed(true)
  sender.downloadURL(url)
  return true
}

function remove(id: unknown): void {
  const entry = find(id)
  if (!entry) return
  stopLive(entry.id)
  entries = entries.filter((x) => x !== entry)
  changed(true)
}

/** Cancels the entry's download if it is still alive in this session (running or resumable). */
function stopLive(id: string): void {
  live.get(id)?.cancel()
  live.delete(id)
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text
}
