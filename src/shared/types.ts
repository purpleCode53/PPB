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
  /** Text the user has selected on the page, if any. */
  selection?: string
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

/** API exposed to the browser UI renderer via the preload script. */
/** CLI coding agents PPB can talk to, using the user's own installed CLI and login. */
export type AiAgentId = 'claude' | 'codex'

export interface AiAgentInfo {
  id: AiAgentId
  label: string
  /** Whether the CLI executable was found on this machine. */
  available: boolean
  /** How to install / log in, shown when it isn't available. */
  setupHint: string
}

export interface AiAgentsState {
  agents: AiAgentInfo[]
  defaultAgent: AiAgentId
}

export interface AskOptions {
  agent?: AiAgentId
  /** Send the active tab (URL, title, text, selection) with the question. Default true. */
  includePage?: boolean
}

/**
 * What an agent does during one answer, streamed to the panel as it happens (like Orca's
 * transcript rows): answer text, reasoning, and browser tool calls with their results.
 */
export type AiEvent =
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool-start'; id: string; name: string; input?: unknown }
  | { type: 'tool-end'; id: string; ok: boolean; output?: string }

/** How an answer ended. Errors reject the ask instead. */
export interface AskResult {
  /** The user pressed stop before the agent finished. */
  stopped: boolean
}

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
    /** The CLI agents and which of them are installed. */
    agents(): Promise<AiAgentsState>
    /** Resolves when the answer is complete; its content arrives through onEvent. */
    ask(question: string, options?: AskOptions): Promise<AskResult>
    onEvent(listener: (event: AiEvent) => void): () => void
    /** Stops the answer in progress; the conversation continues. */
    stop(): Promise<void>
    /** Starts new conversations (all agents). */
    reset(): Promise<void>
  }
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
  aiAgents: 'ai:agents',
  aiAsk: 'ai:ask',
  aiEvent: 'ai:event',
  aiStop: 'ai:stop',
  aiReset: 'ai:reset',
  captureMenu: 'capture:menu',
  captureSave: 'capture:save',
  captureCopy: 'capture:copy',
  captureDiscard: 'capture:discard',
  captureReveal: 'capture:reveal'
} as const
