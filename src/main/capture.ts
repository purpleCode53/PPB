import { access, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, nativeImage, type WebContents } from 'electron'
import type { CaptureMode } from '@shared/types'
import { t } from './i18n'

/** Chromium refuses textures beyond ~16k px per side; very long pages are cut at this height. */
const MAX_FULL_PAGE_HEIGHT = 16_384
/** How long a full-page capture waits for a navigation in progress (e.g. one the AI started) to finish. */
const LOAD_WAIT_MS = 8_000
/** Upper bound for each capture step, so a stuck page ends in an error instead of silence. */
const STEP_TIMEOUT_MS = 5_000

export interface Capture {
  png: Buffer
  width: number
  height: number
  /** Page title at capture time, used for the suggested file name. */
  title: string
}

/**
 * Screenshots a tab into memory; nothing is written until the user saves or copies from the preview.
 * `visible` grabs the current viewport; `full` renders the whole scrollable page via CDP.
 */
export async function capturePage(wc: WebContents, mode: CaptureMode): Promise<Capture> {
  // Dev-only switch to exercise the failure UI: "1" fails with no cause, any other text is the cause.
  const forcedFailure = app.isPackaged ? undefined : process.env.PPB_DEBUG_CAPTURE_FAIL
  if (forcedFailure) throw new Error(forcedFailure === '1' ? '' : forcedFailure)
  const png =
    mode === 'full'
      ? await captureFullPage(wc)
      : (await withTimeout(wc.capturePage(), STEP_TIMEOUT_MS, t('capture.timeout'))).toPNG()
  const image = nativeImage.createFromBuffer(png)
  if (image.isEmpty()) throw new Error(t('ai.captureEmpty'))
  const { width, height } = image.getSize()
  return { png, width, height, title: wc.getTitle() }
}

/** Asks where to save (Downloads + a timestamped name by default). Resolves null if cancelled. */
export async function saveCapture(win: BrowserWindow | null, capture: Capture): Promise<string | null> {
  const options: Electron.SaveDialogOptions = {
    defaultPath: join(app.getPath('downloads'), fileName(capture.title)),
    filters: [{ name: t('capture.pngImage'), extensions: ['png'] }]
  }
  const { canceled, filePath } = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
  if (canceled || !filePath) return null
  // Only a file this save created may be cleaned up; never delete one the user chose to overwrite.
  const existed = await access(filePath).then(
    () => true,
    () => false
  )
  try {
    await writeFile(filePath, capture.png)
  } catch (err) {
    // e.g. ENOSPC leaves a 0-byte PNG behind.
    if (!existed) await unlink(filePath).catch(() => {})
    throw new Error(saveErrorMessage(err))
  }
  return filePath
}

/** Node's file errors ("EACCES: permission denied, open '/full/path'") as a sentence in the UI language, without the path. */
function saveErrorMessage(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | null)?.code
  switch (code) {
    case 'EACCES':
    case 'EPERM':
      return t('capture.errorPermission')
    case 'EROFS':
      return t('capture.errorReadOnly')
    case 'ENOSPC':
    case 'EDQUOT':
      return t('capture.errorNoSpace')
    case 'ENOENT':
    case 'ENOTDIR':
      return t('capture.errorNoFolder')
    case 'EISDIR':
      return t('capture.errorIsFolder')
    case 'ENAMETOOLONG':
      return t('capture.errorNameTooLong')
    default:
      return code ? t('capture.errorSaveCode', { code }) : t('capture.errorSave')
  }
}

export async function copyCapture(capture: Capture): Promise<void> {
  const blob = new Blob([new Uint8Array(capture.png)], { type: 'image/png' })
  await clipboard.write([new ClipboardItem({ 'image/png': blob })])
}

async function captureFullPage(wc: WebContents): Promise<Buffer> {
  // CDP calls are held while a navigation is pending and the new document starts out empty,
  // so let a load in progress (often the AI agent driving the tab) settle first.
  await waitForLoad(wc, LOAD_WAIT_MS)
  if (wc.isDestroyed()) throw new Error(t('capture.tabClosed'))

  const dbg = wc.debugger
  // The automation bridge may already own the debugger; reuse it and leave it attached then.
  const wasAttached = dbg.isAttached()
  if (!wasAttached) dbg.attach('1.3')
  const send = (method: string, params?: object): Promise<any> =>
    withTimeout(
      dbg.sendCommand(method, params),
      STEP_TIMEOUT_MS,
      t('capture.timeoutFull')
    )
  try {
    const metrics = await send('Page.getLayoutMetrics')
    const size = metrics.cssContentSize
    if (!size?.width || !size?.height) throw new Error(t('capture.notDrawn'))
    // contentSize is in device pixels; the ratio is the display scale (2 on Retina).
    const dpr = metrics.contentSize.width / size.width || 1
    const width = Math.ceil(size.width)
    const height = Math.min(Math.ceil(size.height), Math.floor(MAX_FULL_PAGE_HEIGHT / dpr))
    const { data } = await send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width, height, scale: 1 }
    }).catch((err: Error) => {
      // A navigation can still swap the document between the two calls ("Cannot take screenshot with 0 width").
      throw /0 width|0 height/i.test(err.message) ? new Error(t('capture.notDrawn')) : err
    })
    return Buffer.from(data, 'base64')
  } finally {
    if (!wasAttached && !wc.isDestroyed() && dbg.isAttached()) dbg.detach()
  }
}

/** Resolves when the tab stops loading, it is destroyed, or `ms` passes, whichever comes first. */
function waitForLoad(wc: WebContents, ms: number): Promise<void> {
  if (wc.isDestroyed() || !wc.isLoading()) return Promise.resolve()
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      wc.off('did-stop-loading', done)
      wc.off('destroyed', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    wc.on('did-stop-loading', done)
    wc.on('destroyed', done)
  })
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms)
  })
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

function fileName(title: string): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`
  // Strip characters that are invalid in file names on any OS.
  const safe = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().slice(0, 60)
  return `${safe ? `${safe} ` : ''}${t('capture.fileName')} ${stamp}.png`
}
