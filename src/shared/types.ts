export interface TabInfo {
  id: number
  url: string
  title: string
  favicon?: string
  /** Showing the built-in new-tab page (address bar stays empty). */
  isNewTab: boolean
  isLoading: boolean
  canGoBack: boolean
  canGoForward: boolean
}

export interface TabsState {
  tabs: TabInfo[]
  activeId: number | null
}

export interface Bounds {
  x: number
  y: number
  width: number
  height: number
}

export interface PageContext {
  url: string
  title: string
  text: string
}

export type CaptureMode = 'visible' | 'full'

/** A capture held in memory, shown in the preview before anything is saved. */
export interface CapturePreview {
  id: number
  png: Uint8Array
  /** Pixel size (device pixels, so 2× the page size on Retina). */
  width: number
  height: number
}

/** Result of a find-in-page request (Cmd+F). */
export interface FindResult {
  /** 1-based position of the highlighted match; 0 when nothing matched. */
  activeMatchOrdinal: number
  matches: number
}

/** Commands the app menu's shortcuts hand to the UI renderer. */
export type UiCommand = 'focus-address' | 'find' | 'find-next' | 'find-previous'

/** API exposed to the browser UI renderer via the preload script. */
export interface BrowserApi {
  tabs: {
    create(url?: string): Promise<number>
    close(id: number): Promise<void>
    activate(id: number): Promise<void>
    navigate(id: number, input: string): Promise<void>
    back(id: number): Promise<void>
    forward(id: number): Promise<void>
    reload(id: number): Promise<void>
    getState(): Promise<TabsState>
    onState(listener: (state: TabsState) => void): () => void
  }
  layout: {
    setContentBounds(bounds: Bounds): void
  }
  ai: {
    getPageContext(): Promise<PageContext | null>
    /**
     * Resolves with the full answer; chunks arrive earlier through onDelta.
     * `agent` mode lets the AI drive the tabs (Playwright) to test or automate pages.
     */
    ask(question: string, mode?: 'chat' | 'agent'): Promise<string>
    onDelta(listener: (text: string) => void): () => void
    /** Starts a new conversation. */
    reset(): Promise<void>
  }
  find: {
    /** Searches the active tab. `newSearch` starts over; otherwise steps to the next/previous match. */
    start(text: string, forward: boolean, newSearch: boolean): void
    /** Clears the highlights; `focusPage` hands keyboard focus back to the page (closing the bar). */
    stop(focusPage: boolean): void
    onResult(listener: (result: FindResult) => void): () => void
  }
  /** Shortcuts from the app menu that the UI handles (focus the address bar, open find, ...). */
  onCommand(listener: (command: UiCommand) => void): () => void
  capture: {
    /** Pops up the native capture menu at (x, y); resolves null if dismissed. */
    showMenu(x: number, y: number): Promise<CapturePreview | null>
    /** Opens a save dialog for the capture; resolves with the saved path, or null if cancelled. */
    save(id: number): Promise<string | null>
    copy(id: number): Promise<void>
    /** Drops the in-memory capture once the preview closes. */
    discard(id: number): Promise<void>
    /** Shows a saved capture in Finder / Explorer. */
    reveal(path: string): Promise<void>
  }
}

export const IPC = {
  tabsCreate: 'tabs:create',
  tabsClose: 'tabs:close',
  tabsActivate: 'tabs:activate',
  tabsNavigate: 'tabs:navigate',
  tabsBack: 'tabs:back',
  tabsForward: 'tabs:forward',
  tabsReload: 'tabs:reload',
  tabsGetState: 'tabs:get-state',
  tabsState: 'tabs:state',
  layoutSetBounds: 'layout:set-bounds',
  aiPageContext: 'ai:page-context',
  aiAsk: 'ai:ask',
  aiDelta: 'ai:delta',
  aiReset: 'ai:reset',
  findStart: 'find:start',
  findStop: 'find:stop',
  findResult: 'find:result',
  uiCommand: 'ui:command',
  captureMenu: 'capture:menu',
  captureSave: 'capture:save',
  captureCopy: 'capture:copy',
  captureDiscard: 'capture:discard',
  captureReveal: 'capture:reveal'
} as const
