import type { BrowserWindow, WebContents } from 'electron'

/** How long to wait for a fullscreen transition's end event before trying again anyway. */
const TRANSITION_TIMEOUT_MS = 2000
/** World id for scripts PPB runs in a page; the page's own JS can't patch functions there. */
const PPB_WORLD_ID = 1001

/**
 * Drives the window's native fullscreen on behalf of pages (HTML fullscreen: videos, games, ...).
 *
 * On macOS entering or leaving fullscreen is an animated transition, and asking for the opposite
 * state while one runs (a page calling `exitFullscreen()` right after `requestFullscreen()`)
 * leaves Electron's window and the page disagreeing about fullscreen, or worse. So only the
 * latest wanted state is kept, and it is applied once no transition is running.
 */
export class WindowFullscreen {
  /** The state pages want, or null when the window's fullscreen is the user's business. */
  private wanted: boolean | null = null
  private transitioning = false
  private timer: ReturnType<typeof setTimeout> | null = null

  /** `onUserLeave`: the window left fullscreen without PPB asking (green button, menu, ...). */
  constructor(
    private readonly window: BrowserWindow,
    onUserLeave: () => void
  ) {
    window.on('enter-full-screen', () => this.settled())
    window.on('leave-full-screen', () => {
      if (this.transitioning) return this.settled()
      // Not ours: forget what pages wanted, or apply() would put the window right back.
      this.wanted = null
      this.settled()
      onUserLeave()
    })
    window.once('closed', () => this.clearTimer())
  }

  /** True while the window is (or is becoming) fullscreen because a page asked for it. */
  get managed(): boolean {
    return this.wanted !== null
  }

  set(fullscreen: boolean): void {
    this.wanted = fullscreen
    this.apply()
  }

  private apply(): void {
    if (this.transitioning || this.wanted === null || this.window.isDestroyed()) return
    if (this.window.isFullScreen() === this.wanted) {
      // Back to windowed as asked: the window is the user's again.
      if (!this.wanted) this.wanted = null
      return
    }
    this.transitioning = true
    // Set before the call: on some platforms the end event fires synchronously inside it.
    this.timer = setTimeout(() => this.settled(), TRANSITION_TIMEOUT_MS)
    this.window.setFullScreen(this.wanted)
  }

  private settled(): void {
    this.clearTimer()
    this.transitioning = false
    this.apply()
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}

/** Takes a page out of HTML fullscreen, as if it had called `document.exitFullscreen()` itself. */
export function exitPageFullscreen(wc: WebContents): void {
  if (wc.isDestroyed()) return
  // An isolated world, so a page that replaced `document.exitFullscreen` can't refuse.
  void wc
    .executeJavaScriptInIsolatedWorld(PPB_WORLD_ID, [
      { code: 'if (document.fullscreenElement) document.exitFullscreen().catch(() => {})' }
    ])
    .catch(() => {})
}
