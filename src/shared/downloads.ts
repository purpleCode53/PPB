/** Download history shared by the main process (src/main/downloads.ts), the preload and the UI. */

export type DownloadState = 'progressing' | 'completed' | 'cancelled' | 'interrupted'

export interface DownloadEntry {
  id: string
  /** File name on disk (the one picked in the save dialog), or the suggested name before that. */
  fileName: string
  /** Where the download came from. */
  url: string
  /** Absolute path on disk; empty until the save dialog is answered. */
  savePath: string
  /** 0 when the server didn't say. */
  totalBytes: number
  receivedBytes: number
  /** ms since epoch. */
  startedAt: number
  endedAt?: number
  state: DownloadState
  paused?: boolean
  // ---- worked out by the main process each time the list is read; not stored ----
  /** Completed and the file is still where it was saved. */
  exists?: boolean
  /** Opening it can run a program (.app, .exe, .sh, ...): "열기" asks first. */
  executable?: boolean
  /** "다시 시도" can download it again (an http(s) source). */
  canRetry?: boolean
}

/** What "열기" did. */
export type DownloadOpenResult = 'opened' | 'cancelled' | 'missing' | { error: string }

export interface DownloadsApi {
  /** Newest first. */
  list(): Promise<DownloadEntry[]>
  /** Opens the file in its default app (asks first for executable files). Looked up by id only. */
  open(id: string): Promise<DownloadOpenResult>
  /** Shows the file in Finder / Explorer; false when it's gone. */
  reveal(id: string): Promise<boolean>
  cancel(id: string): Promise<void>
  /** Downloads a failed or cancelled entry again (the save dialog asks where). */
  retry(id: string): Promise<boolean>
  /** Removes one entry from the list; the file on disk stays. */
  remove(id: string): Promise<void>
  /** Removes every finished entry from the list; files on disk stay. */
  clear(): Promise<void>
  /** The list changed (a download started, progressed, finished, was removed). */
  onChanged(listener: (entries: DownloadEntry[]) => void): () => void
}

export const DOWNLOAD_IPC = {
  list: 'downloads:list',
  open: 'downloads:open',
  reveal: 'downloads:reveal',
  cancel: 'downloads:cancel',
  retry: 'downloads:retry',
  remove: 'downloads:remove',
  clear: 'downloads:clear',
  changed: 'downloads:changed'
} as const
