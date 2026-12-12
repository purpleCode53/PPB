import type { BaseTheme, ThemeColor, ThemeSettings } from './theme'
import type { HistoryApi } from './history'
import type { DownloadsApi } from './downloads'
import type { AiModelsApi } from './aiModels'
import type { I18nApi } from './i18n/ipc'

export interface TabInfo {
  id: number
  url: string
  title: string
  favicon?: string
  /** Set while the main frame failed to load; the UI shows an error screen instead of the page. */
  loadError?: LoadError
  /** Showing the built-in new-tab page (address bar stays empty). */
  isNewTab: boolean
  isLoading: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** Pinned tabs sit at the left as small icon-only tabs, can't be closed by Cmd+W and come back on restart. */
  pinned: boolean
}

/** A saved page, shown in the bookmarks bar under the toolbar (or in one of its folders). */
export interface Bookmark {
  id: string
  url: string
  title: string
  favicon?: string
  /** The folder it sits in; absent for bookmarks on the bar itself. */
  folderId?: string
}

/** A folder on the bookmarks bar. Folders hold bookmarks only (one level, no nesting). */
export interface BookmarkFolder {
  id: string
  kind: 'folder'
  title: string
}

/**
 * Bookmarks and folders, stored as one flat list (`bookmarks.json`): the bar shows the entries
 * without `folderId` in list order, and a folder shows its bookmarks in list order.
 */
export type BookmarkNode = Bookmark | BookmarkFolder

export function isBookmarkFolder(node: BookmarkNode): node is BookmarkFolder {
  return (node as BookmarkFolder).kind === 'folder'
}

/** What the renderer should do after the native bookmark menu closes. */
export type BookmarkMenuAction = 'rename' | 'new-folder' | null

export interface LoadError {
  /** Chromium net error code, e.g. -105. */
  code: number
  /** Chromium's error name, e.g. ERR_NAME_NOT_RESOLVED. */
  description: string
  url: string
}

export interface TabsState {
  incognito?: boolean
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
  /** The tab it came from. */
  tabId?: number
  url: string
  title: string
  text: string
  /** Text the user has selected on the page, if any. */
  selection?: string
  /** The page was still loading and its text couldn't be read in time; `text` is empty. */
  loading?: boolean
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

/** A capture handed to the AI panel. The image stays in the main process; the UI only holds the id. */
export interface AiAttachment {
  id: number
  /** Small PNG of the top of the capture, for the chip and the chat. */
  thumbnail: Uint8Array
  width: number
  height: number
  /** How many images the agent gets (long pages are cut into several). */
  parts: number
}

/** Result of a find-in-page request (Cmd+F). */
export interface FindResult {
  /** 1-based position of the highlighted match; 0 when nothing matched. */
  activeMatchOrdinal: number
  matches: number
}

/** Commands the app menu's shortcuts hand to the UI renderer. */
export type UiCommand =
  | 'theme'
  | 'ai-models'
  | 'focus-address'
  | 'find'
  | 'find-next'
  | 'find-previous'
  | 'tab-overview'
  | 'passwords'
  | 'history'
  | 'downloads'

/** A saved login as the UI sees it. The password itself only leaves the main process on request. */
export interface SavedLogin {
  id: string
  /** `https://example.com`: logins are only offered on this exact origin. */
  origin: string
  username: string
  createdAt: number
  /** Last time it was filled into a page; 0 if never. */
  lastUsedAt: number
}

/** "Save this password?" offer for a login just submitted in a tab. */
export interface PasswordOffer {
  /** Opaque id for answering; the password stays in the main process. */
  id: string
  tabId: number
  origin: string
  username: string
  /** True when a login with this username exists and only the password changed. */
  update: boolean
}

export type PasswordOfferAnswer = 'save' | 'never' | 'dismiss'

export interface PasswordList {
  logins: SavedLogin[]
  /** Sites the user chose never to save passwords for. */
  neverSave: string[]
  /** False when the OS keychain can't encrypt (then nothing is saved). */
  available: boolean
}

/** A small snapshot of one tab, for the all-tabs overview. */
export interface TabThumbnail {
  id: number
  /** JPEG bytes; null when the page could not be captured. */
  jpeg: Uint8Array | null
}

/**
 * Where one tab's live page goes in the all-tabs overview: a card's preview area, in window
 * coordinates (CSS pixels of the UI). The page is shown there, scaled down, and stays usable.
 */
export interface OverviewCell extends Bounds {
  id: number
}

/**
 * Most tabs the overview shows live at once. Each live card is a page rendering and running at
 * full speed, so the others (cards scrolled out of view, or past this many) show a snapshot.
 */
export const MAX_LIVE_OVERVIEW = 12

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
  /** Whether the agent can take images with the question (captures sent from the preview). */
  images: boolean
}

export interface AiAgentsState {
  agents: AiAgentInfo[]
  defaultAgent: AiAgentId
}

export interface AskOptions {
  agent?: AiAgentId
  /** Send the active tab (URL, title, text, selection) with the question. Default true. */
  includePage?: boolean
  /**
   * More tabs sent with the question besides the active one (the chips added with "+ 탭"). They go
   * even when `includePage` is false. At most MAX_ASK_TABS tabs go in all.
   */
  tabIds?: number[]
  /** Ids from `capture.attachToAi`; their images go with the question and are then dropped. */
  attachments?: number[]
}

/** Most tabs one question can carry, the active tab included. */
export const MAX_ASK_TABS = 6

/**
 * What an agent does during one answer, streamed to the panel as it happens (like Orca's
 * transcript rows): answer text, reasoning, and browser tool calls with their results.
 */
export type AiEvent =
  | { type: 'usage'; usage: AiUsage }
  | { type: 'text'; text: string }
  | { type: 'thinking'; text: string }
  | { type: 'tool-start'; id: string; name: string; input?: unknown }
  | { type: 'tool-end'; id: string; ok: boolean; output?: string }
  /** The agent's tab arrived on a site (first time this answer); `known` = within the allowed scope. */
  | { type: 'site'; origin: string; url: string; known: boolean }
  /** Something the user should know about this answer, e.g. the conversation started over for a new model. */
  | { type: 'notice'; text: string }

/** A plan usage window the CLI reports (e.g. Claude's 5-hour and weekly limits). */
export interface AiUsageLimit {
  /** Stable key: `five_hour`, `seven_day`, `primary`, ... */
  id: string
  /** Fallback label when the window length is unknown (the id, e.g. `primary`). */
  label: string
  /** Window length; the panel names it in the UI language (`5시간` / `5h`, `주간` / `Weekly`). */
  windowMinutes?: number
  usedPercent: number
  /** Unix seconds. */
  resetsAt?: number
}

/**
 * Token usage of one agent's conversation, as its CLI reports it (shown at the bottom of the
 * panel, like Orca). Each event carries the fields it knows; the panel merges them.
 */
export interface AiUsage {
  /** Tokens the model handled on its latest call: how full the context is. */
  contextTokens?: number
  contextWindow?: number
  /** Totals for this conversation (input includes cached tokens). */
  inputTokens?: number
  outputTokens?: number
  /** API list-price equivalent, reported by Claude. Not what a subscription is billed. */
  costUsd?: number
  limits?: AiUsageLimit[]
}

/** How an answer ended. Errors reject the ask instead. */
export interface AskResult {
  /** The user pressed stop before the agent finished. */
  stopped: boolean
}

/** Completion shares the stream's IPC channel so it follows every answer event. */
export type AiStreamEvent = AiEvent | (
  { type: 'complete'; requestId: number } & ({ result: AskResult } | { error: string })
)

/** What kind of hard-to-undo action an agent was about to take (see src/main/safety). */
export type RiskKind =
  | 'payment'
  | 'send'
  | 'login'
  | 'password'
  | 'submit'
  | 'delete'
  | 'upload'
  | 'download'
  | 'dialog'
  | 'frame'
  | 'script'
  | 'navigate'

/**
 * The app stopped an agent right before a risky action and asks the user. Decided by the main
 * process from the real tool call and the element/page it targets, not from what the agent says.
 */
export interface ConfirmRequest {
  id: string
  agent: AiAgentId
  kind: RiskKind
  /** One line: what is about to happen, e.g. `'구매하기' 버튼 클릭`. */
  title: string
  /** The site it happens on (page origin), e.g. `https://shop.example.com`. */
  origin: string
  /** Where data goes when that differs from `origin` (a form's action, a link, a new site). */
  target?: string
  /** Extra lines: files, script code, form fields, the dialog text. */
  details?: string[]
  /** The agent's tool call that led here, as the panel labels it (e.g. `browser_click`). */
  tool?: string
  /** Why PPB counts it as risky, e.g. `제출 버튼 · POST 폼`. */
  reason: string
}

export type ConfirmAnswer = { allow: true } | { allow: false; reason?: string }

/** A saved AI-panel command: typing `/name` in the composer expands to `prompt`. */
export interface SavedCommand {
  /** Without the leading slash; no spaces; unique (case-insensitive). */
  name: string
  prompt: string
}

export interface BrowserApi {
  i18n: I18nApi
  theme: {
    get(): Promise<ThemeSettings>
    select(base: BaseTheme): Promise<void>
    setColor(base: BaseTheme, key: ThemeColor, color: string): Promise<void>
    reset(base: BaseTheme): Promise<void>
    onChange(listener: (theme: ThemeSettings) => void): () => void
  }
  tabs: {
    create(url?: string): Promise<number>
    close(id: number): Promise<void>
    activate(id: number): Promise<void>
    navigate(id: number, input: string): Promise<void>
    back(id: number): Promise<void>
    forward(id: number): Promise<void>
    reload(id: number): Promise<void>
    getState(): Promise<TabsState>
    /** Snapshots of every tab, in tab-strip order, for the all-tabs overview. */
    thumbnails(): Promise<TabThumbnail[]>
    /**
     * Shows the listed tabs' live pages over the overview's cards; `null` ends the overview and
     * puts the active tab back in the page area. An empty list hides every page (a dialog is on top).
     */
    setOverviewLayout(cells: OverviewCell[] | null): void
    /** A page in the overview took keyboard focus (it was clicked). */
    onOverviewFocus(listener: (id: number) => void): () => void
    onState(listener: (state: TabsState) => void): () => void
    /** Pops up the native tab menu (pin/unpin, close) at (x, y). */
    showMenu(id: number, x: number, y: number): Promise<void>
  }
  bookmarks: {
    list(): Promise<BookmarkNode[]>
    /** Adds the tab's page at the end of the bar, or removes it (wherever it is) if already saved (the star button, Cmd+D). */
    toggle(tabId: number): Promise<void>
    /** Renames a bookmark or a folder. */
    rename(id: string, title: string): Promise<void>
    /** Removes a bookmark (a folder's bookmarks go back to the bar in its place). */
    remove(id: string): Promise<void>
    /** Adds a folder to the bar before `beforeId` (null: at the end); resolves with its id. */
    createFolder(title: string, beforeId: string | null): Promise<string | null>
    /**
     * Moves a bookmark or folder into `folderId` (null: the bar itself), before the sibling
     * `beforeId` (null: at the end). Folders only move on the bar.
     */
    move(id: string, folderId: string | null, beforeId: string | null): Promise<void>
    /**
     * Pops up the native menu for a bookmark or folder (`id`), or for the bar's empty space (null),
     * at (x, y). Resolves with what the renderer should do next (inline rename / new folder name).
     */
    showMenu(id: string | null, x: number, y: number): Promise<BookmarkMenuAction>
    onChange(listener: (bookmarks: BookmarkNode[]) => void): () => void
  }
  layout: {
    setContentBounds(bounds: Bounds): void
    /** JPEG of the active page as it looks now, shown in its place while HTML has to cover it (folder menus). */
    pageSnapshot(): Promise<Uint8Array | null>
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
    /**
     * Stops the agent at once and takes its hands off the browser: browser access is cut before the
     * answer winds down, and it stays cut until the next question, so the user can carry on in the tab.
     */
    takeOver(): Promise<void>
    /** The agent is waiting for the user before a risky action. */
    onConfirm(listener: (request: ConfirmRequest) => void): () => void
    /** A confirmation went away without an answer from this panel (stop, take over, ...). */
    onConfirmDone(listener: (id: string) => void): () => void
    answerConfirm(id: string, answer: ConfirmAnswer): Promise<void>
  }
  find: {
    /** Searches the active tab. `newSearch` starts over; otherwise steps to the next/previous match. */
    start(text: string, forward: boolean, newSearch: boolean): void
    /** Clears the highlights; `focusPage` hands keyboard focus back to the page (closing the bar). */
    stop(focusPage: boolean): void
    onResult(listener: (result: FindResult) => void): () => void
  }
  /** Visited pages (src/main/history.ts). */
  history: HistoryApi
  /** Shortcuts from the app menu that the UI handles (focus the address bar, open find, ...). */
  onCommand(listener: (command: UiCommand) => void): () => void
  passwords: {
    list(): Promise<PasswordList>
    /** Returns the password after the OS confirms it's the user (Touch ID where available); null if refused. */
    reveal(id: string): Promise<string | null>
    /** Copies the password to the clipboard after the same check; false if refused. */
    copy(id: string): Promise<boolean>
    remove(id: string): Promise<void>
    removeNeverSave(origin: string): Promise<void>
    answerOffer(id: string, answer: PasswordOfferAnswer): Promise<void>
    /** A login was submitted that isn't saved yet (or its password changed). */
    onOffer(listener: (offer: PasswordOffer) => void): () => void
    /** The saved logins changed (saved, removed, ...). */
    onChanged(listener: () => void): () => void
  }
  commands: {
    list(): Promise<SavedCommand[]>
    /** Replaces the whole list; rejects with a readable message when a name is empty or taken. */
    save(commands: SavedCommand[]): Promise<SavedCommand[]>
  }
  capture: {
    /** Pops up the native capture menu at (x, y); resolves null if dismissed. */
    showMenu(x: number, y: number): Promise<CapturePreview | null>
    /** Fires when a menu item is picked, i.e. capturing has begun (it can take a while mid-navigation). */
    onStarted(listener: () => void): () => void
    /** Opens a save dialog for the capture; resolves with the saved path, or null if cancelled. */
    save(id: number): Promise<string | null>
    copy(id: number): Promise<void>
    /** Drops the in-memory capture once the preview closes. */
    discard(id: number): Promise<void>
    /** Shows a saved capture in Finder / Explorer. */
    reveal(path: string): Promise<void>
    /** Hands the capture to the AI panel (the preview's capture is consumed). */
    attachToAi(id: number): Promise<AiAttachment>
    /** Drops an attachment that wasn't sent (chip removed). */
    discardAttachment(id: number): Promise<void>
  }
  /** Download history (src/main/downloads.ts). */
  downloads: DownloadsApi
  /** Each AI agent's model (the panel's picker and the AI 모델 dialog). */
  aiModels: AiModelsApi
}

export const IPC = {
  pwList: 'pw:list',
  pwReveal: 'pw:reveal',
  pwCopy: 'pw:copy',
  pwRemove: 'pw:remove',
  pwRemoveNeverSave: 'pw:remove-never-save',
  pwAnswerOffer: 'pw:answer-offer',
  pwOffer: 'pw:offer',
  pwChanged: 'pw:changed',
  /** Tab preload -> main. Never handled for the UI. */
  pwTabQuery: 'pw-tab:query',
  pwTabFill: 'pw-tab:fill',
  pwTabSubmitted: 'pw-tab:submitted',
  commandsList: 'commands:list',
  commandsSave: 'commands:save',
  tabsCreate: 'tabs:create',
  tabsClose: 'tabs:close',
  tabsActivate: 'tabs:activate',
  tabsNavigate: 'tabs:navigate',
  tabsBack: 'tabs:back',
  tabsForward: 'tabs:forward',
  tabsReload: 'tabs:reload',
  tabsGetState: 'tabs:get-state',
  tabsThumbnails: 'tabs:thumbnails',
  tabsOverviewLayout: 'tabs:overview-layout',
  tabsOverviewFocus: 'tabs:overview-focus',
  tabsState: 'tabs:state',
  tabsMenu: 'tabs:menu',
  bookmarksList: 'bookmarks:list',
  bookmarksToggle: 'bookmarks:toggle',
  bookmarksRename: 'bookmarks:rename',
  bookmarksRemove: 'bookmarks:remove',
  bookmarksMenu: 'bookmarks:menu',
  bookmarksCreateFolder: 'bookmarks:create-folder',
  bookmarksMove: 'bookmarks:move',
  bookmarksChanged: 'bookmarks:changed',
  layoutSetBounds: 'layout:set-bounds',
  layoutPageSnapshot: 'layout:page-snapshot',
  aiPageContext: 'ai:page-context',
  aiAgents: 'ai:agents',
  aiAsk: 'ai:ask',
  aiEvent: 'ai:event',
  aiStop: 'ai:stop',
  aiReset: 'ai:reset',
  aiTakeOver: 'ai:take-over',
  aiConfirm: 'ai:confirm',
  aiConfirmDone: 'ai:confirm-done',
  aiConfirmAnswer: 'ai:confirm-answer',
  findStart: 'find:start',
  findStop: 'find:stop',
  findResult: 'find:result',
  uiCommand: 'ui:command',
  captureMenu: 'capture:menu',
  captureStarted: 'capture:started',
  captureSave: 'capture:save',
  captureCopy: 'capture:copy',
  captureDiscard: 'capture:discard',
  captureReveal: 'capture:reveal',
  captureAttachToAi: 'capture:attach-to-ai',
  captureDiscardAttachment: 'capture:discard-attachment'
} as const
