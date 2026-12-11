import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  session,
  shell,
  type Session,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  type WebContents
} from 'electron'

import type { MessageKey } from '@shared/i18n'
import { isIncognito } from './incognito'
import { t } from './i18n'

/**
 * App-wide Electron hardening. Web pages run in sandboxed tabs without a preload; only the UI
 * window gets the `window.browser` API, so these guards keep that API (and OS permissions) away
 * from web content.
 */

/** The UI page: Vite's dev server in development, the bundled file in production. */
const UI_URL = process.env.ELECTRON_RENDERER_URL
  ? new URL('/', process.env.ELECTRON_RENDERER_URL).href
  : pathToFileURL(join(__dirname, '../renderer/index.html')).href

/** webContents ids of UI windows (never tabs). */
const uiContents = new Set<number>()

/** Call once at startup, before `app.whenReady()`. */
export function installSecurityGuards(): void {
  // Every renderer, including any created later, runs in the Chromium sandbox.
  app.enableSandbox()

  // No Web Bluetooth (like USB/HID/serial below): `navigator.bluetooth` doesn't exist. Merely
  // starting a device scan makes macOS ask for Bluetooth access, and until that is answered the
  // scan blocks the main process, freezing the whole app. Pages feature-detect it, as in Safari.
  app.commandLine.appendSwitch('disable-blink-features', 'WebBluetooth')

  app.on('web-contents-created', (_e, contents) => {
    // PPB never uses <webview>; refuse it so no page can embed one with its own preferences.
    contents.on('will-attach-webview', (event) => event.preventDefault())
    // Backstop if a device chooser ever opens anyway: there's no picker UI, so cancel the request.
    contents.on('select-bluetooth-device', (event, _devices, callback) => {
      event.preventDefault()
      callback('')
    })
  })

  void app.whenReady().then(() => installPermissionHandlers(session.defaultSession))
}

/** The UI window must never leave its own page: a dropped file or link would otherwise load there with the preload API. */
export function guardUiWindow(win: BrowserWindow): void {
  const wc = win.webContents
  uiContents.add(wc.id)
  wc.once('destroyed', () => uiContents.delete(wc.id))
  wc.on('will-navigate', (event, url) => {
    if (!isUiUrl(url)) event.preventDefault()
  })
  wc.on('will-redirect', (event, url) => {
    if (!isUiUrl(url)) event.preventDefault()
  })
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
}

function isUiUrl(url: string): boolean {
  try {
    const u = new URL(url)
    const ui = new URL(UI_URL)
    if (u.origin !== ui.origin) return false
    // Dev server: only the root page (newtab.html etc. share the origin but are not the UI).
    if (ui.protocol !== 'file:') return u.pathname === '/' || u.pathname === '/index.html'
    return u.pathname === ui.pathname
  } catch {
    return false
  }
}

/** True only for the top frame of a UI window showing the UI page. */
function isTrustedSender(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame
  return (
    uiContents.has(event.sender.id) && !!frame && frame === event.sender.mainFrame && isUiUrl(frame.url)
  )
}

/** `ipcMain.handle` that rejects calls from anything other than the UI page. */
export function handle(channel: string, listener: (event: IpcMainInvokeEvent, ...args: any[]) => unknown): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (!isTrustedSender(event)) throw new Error(`Blocked IPC "${channel}" from an untrusted sender`)
    return listener(event, ...args)
  })
}

/** `ipcMain.on` that ignores messages from anything other than the UI page. */
export function on(channel: string, listener: (event: IpcMainEvent, ...args: any[]) => void): void {
  ipcMain.on(channel, (event, ...args) => {
    if (isTrustedSender(event)) listener(event, ...args)
  })
}

// ---- IPC from web pages in tabs (the tab preload, src/preload/tab.ts) ----

/** Who sent a tab message: the tab, and the web origin of its page as the browser sees it. */
export interface TabSender {
  tabId: number
  origin: string
  contents: WebContents
}

/** Maps a webContents to its tab id; set by whoever owns the tabs (index.ts). */
let tabIdOf: (contents: WebContents) => number | undefined = () => undefined

export function setTabResolver(resolve: (contents: WebContents) => number | undefined): void {
  tabIdOf = resolve
}

/**
 * The sender of a tab message, or null unless it is the top frame of a tab showing an http(s)
 * page. The origin comes from the frame's URL, never from what the page sends.
 */
function tabSender(event: IpcMainEvent | IpcMainInvokeEvent): TabSender | null {
  if (uiContents.has(event.sender.id)) return null
  const tabId = tabIdOf(event.sender)
  const frame = event.senderFrame
  if (tabId === undefined || !frame || frame !== event.sender.mainFrame) return null
  try {
    const url = new URL(frame.url)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return { tabId, origin: url.origin, contents: event.sender }
  } catch {
    return null
  }
}

/** `ipcMain.handle` for tab pages: rejects anything but a tab's top frame on an http(s) page. */
export function handleFromTab(
  channel: string,
  listener: (sender: TabSender, ...args: unknown[]) => unknown
): void {
  ipcMain.handle(channel, (event, ...args) => {
    const sender = tabSender(event)
    if (!sender) throw new Error(`Blocked IPC "${channel}" from an untrusted sender`)
    return listener(sender, ...args)
  })
}

/** `ipcMain.on` for tab pages: ignores anything but a tab's top frame on an http(s) page. */
export function onFromTab(channel: string, listener: (sender: TabSender, ...args: unknown[]) => void): void {
  ipcMain.on(channel, (event, ...args) => {
    const sender = tabSender(event)
    if (sender) listener(sender, ...args)
  })
}

// ---- OS permissions requested by web pages ----

/** Harmless or user-gesture-bound; granted without asking. */
const ALWAYS_ALLOWED = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write'])

/** Worth asking the user about; everything not listed here or above is denied. */
const ASK_LABELS: Record<string, MessageKey> = {
  media: 'permission.media',
  geolocation: 'permission.geolocation',
  notifications: 'permission.notifications',
  'clipboard-read': 'permission.clipboardRead',
  midiSysex: 'permission.midiSysex'
}

function originOf(url: string): string {
  try {
    return new URL(url).origin
  } catch {
    return ''
  }
}

export function installPermissionHandlers(ses: Session): () => void {
  const decisions = new Map<string, boolean>()
  let closed = false
  // Read when asking, so a language change applies to the next question.
  const detail = (): string => (isIncognito(ses) ? t('permission.rememberIncognito') : t('permission.remember'))

  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    if (closed) return callback(false)
    // The UI itself needs nothing beyond what's always allowed.
    if (uiContents.has(contents.id)) return callback(ALWAYS_ALLOWED.has(permission))
    if (ALWAYS_ALLOWED.has(permission)) return callback(true)

    if (permission === 'openExternal') {
      const url = (details as { externalURL?: string }).externalURL ?? ''
      void confirmOpenExternal(contents, url).then(callback)
      return
    }

    const label = ASK_LABELS[permission]
    const origin = originOf(details.requestingUrl || contents.getURL())
    if (!label || !origin || origin === 'null' || !/^https?:/.test(origin)) return callback(false)

    const mediaTypes = (details as { mediaTypes?: string[] }).mediaTypes ?? []
    const what =
      permission === 'media' && mediaTypes.length
        ? mediaTypes.map((m) => t(m === 'video' ? 'permission.camera' : 'permission.microphone')).join(t('permission.listSeparator'))
        : t(label)
    const key = `${origin} ${permission}:${mediaTypes.slice().sort().join(',')}`
    const known = decisions.get(key)
    if (known !== undefined) return callback(known)

    void ask(contents, t('permission.request', { origin, what }), detail())
      .then((allowed) => {
        if (!closed) decisions.set(key, allowed)
        callback(!closed && allowed)
      }, () => callback(false))
  })

  // Synchronous checks (navigator.permissions.query, Notification.permission, ...).
  ses.setPermissionCheckHandler((contents, permission, requestingOrigin) => {
    if (closed) return false
    if (ALWAYS_ALLOWED.has(permission)) return true
    if (contents && uiContents.has(contents.id)) return false
    for (const [key, allowed] of decisions) {
      if (allowed && key.startsWith(`${requestingOrigin} ${permission}:`)) return true
    }
    return false
  })

  // No USB/HID/serial/Bluetooth access for web pages.
  ses.setDevicePermissionHandler(() => false)
  return () => {
    closed = true
    decisions.clear()
  }
}

function ask(contents: WebContents, message: string, detail: string): Promise<boolean> {
  const win = BrowserWindow.fromWebContents(contents) ??
    BrowserWindow.getAllWindows().find((window) => window.webContents.session === contents.session)
  const options: Electron.MessageBoxOptions = {
    type: 'question',
    buttons: [t('permission.block'), t('permission.allow')],
    defaultId: 0,
    cancelId: 0,
    message,
    detail
  }
  const result = win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)
  return result.then(({ response }) => response === 1)
}

/** Schemes that never go to another app: local files, scripts and browser internals. */
const NEVER_EXTERNAL = /^(file|javascript|data|blob|about|chrome|devtools|view-source|filesystem):/i

/**
 * Opens a non-web link (mailto:, zoommtg:, ...) in its app only after the user agrees,
 * like Chrome's "Open in app?" prompt. Local and internal schemes are always refused.
 */
export async function confirmOpenExternal(contents: WebContents, url: string): Promise<boolean> {
  if (isIncognito(contents) || !url || NEVER_EXTERNAL.test(url) || /^https?:/i.test(url)) return false
  const scheme = url.slice(0, url.indexOf(':'))
  const allowed = await ask(
    contents,
    t('permission.openExternal', { scheme }),
    url.length > 200 ? `${url.slice(0, 200)}…` : url
  )
  return allowed
}

/** Opens `url` in its external app after confirmation (for links that want a new window). */
export async function openExternalSafely(contents: WebContents, url: string): Promise<void> {
  if (await confirmOpenExternal(contents, url)) await shell.openExternal(url)
}
