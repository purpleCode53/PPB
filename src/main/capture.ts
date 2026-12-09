import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, nativeImage, type WebContents } from 'electron'
import type { CaptureMode } from '@shared/types'

/** Chromium refuses textures beyond ~16k px per side; very long pages are cut at this height. */
const MAX_FULL_PAGE_HEIGHT = 16_384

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
  const png = mode === 'full' ? await captureFullPage(wc) : (await wc.capturePage()).toPNG()
  const image = nativeImage.createFromBuffer(png)
  if (image.isEmpty()) throw new Error('캡처한 이미지가 비어 있습니다.')
  const { width, height } = image.getSize()
  return { png, width, height, title: wc.getTitle() }
}

/** Asks where to save (Downloads + a timestamped name by default). Resolves null if cancelled. */
export async function saveCapture(win: BrowserWindow | null, capture: Capture): Promise<string | null> {
  const options: Electron.SaveDialogOptions = {
    defaultPath: join(app.getPath('downloads'), fileName(capture.title)),
    filters: [{ name: 'PNG 이미지', extensions: ['png'] }]
  }
  const { canceled, filePath } = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
  if (canceled || !filePath) return null
  await writeFile(filePath, capture.png)
  return filePath
}

export async function copyCapture(capture: Capture): Promise<void> {
  const blob = new Blob([new Uint8Array(capture.png)], { type: 'image/png' })
  await clipboard.write([new ClipboardItem({ 'image/png': blob })])
}

async function captureFullPage(wc: WebContents): Promise<Buffer> {
  const dbg = wc.debugger
  // The automation bridge may already own the debugger; reuse it and leave it attached then.
  const wasAttached = dbg.isAttached()
  if (!wasAttached) dbg.attach('1.3')
  try {
    const metrics = await dbg.sendCommand('Page.getLayoutMetrics')
    const size = metrics.cssContentSize
    // contentSize is in device pixels; the ratio is the display scale (2 on Retina).
    const dpr = metrics.contentSize.width / size.width || 1
    const width = Math.ceil(size.width)
    const height = Math.min(Math.ceil(size.height), Math.floor(MAX_FULL_PAGE_HEIGHT / dpr))
    const { data } = await dbg.sendCommand('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: true,
      clip: { x: 0, y: 0, width, height, scale: 1 }
    })
    return Buffer.from(data, 'base64')
  } finally {
    if (!wasAttached && dbg.isAttached()) dbg.detach()
  }
}

function fileName(title: string): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`
  // Strip characters that are invalid in file names on any OS.
  const safe = title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '').trim().slice(0, 60)
  return `${safe ? `${safe} ` : ''}캡처 ${stamp}.png`
}
