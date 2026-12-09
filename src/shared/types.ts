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
    /** Resolves with the full answer; chunks arrive earlier through onDelta. */
    ask(question: string): Promise<string>
    onDelta(listener: (text: string) => void): () => void
    /** Starts a new conversation. */
    reset(): Promise<void>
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
  aiReset: 'ai:reset'
} as const
