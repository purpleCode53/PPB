/** Browsing history: shared between the main process (src/main/history.ts) and the UI. */

/** One visit to a page, as shown in the history view. */
export interface HistoryEntry {
  id: string
  url: string
  title: string
  favicon?: string
  /** Epoch milliseconds of the (latest) visit. */
  visitedAt: number
}

export interface HistoryQuery {
  /** Keeps entries whose title or URL contains this text (case-insensitive). */
  text?: string
  /** Newest first; skip this many matches (paging). */
  offset?: number
  limit?: number
}

export interface HistoryPage {
  entries: HistoryEntry[]
  /** More matches exist past `offset + entries.length`. */
  hasMore: boolean
}

/** How a history entry opens: in the active tab, or in a new tab left in the background. */
export type HistoryOpenMode = 'current' | 'new-tab'

export interface HistoryApi {
  query(query: HistoryQuery): Promise<HistoryPage>
  open(url: string, mode: HistoryOpenMode): Promise<void>
  remove(ids: string[]): Promise<void>
  /** Removes visits with `from <= visitedAt < to` (a day in the user's time zone). */
  removeRange(from: number, to: number): Promise<void>
  clear(): Promise<void>
  /** History changed (a visit was recorded or entries were removed). */
  onChange(listener: () => void): () => void
}

export const HISTORY_IPC = {
  query: 'history:query',
  open: 'history:open',
  remove: 'history:remove',
  removeRange: 'history:remove-range',
  clear: 'history:clear',
  changed: 'history:changed'
} as const
