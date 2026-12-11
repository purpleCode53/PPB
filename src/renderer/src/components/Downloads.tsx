import { useCallback, useEffect, useRef, useState } from 'react'
import type { DownloadEntry } from '@shared/downloads'
import { errorMessage } from '../errorMessage'
import './Downloads.css'

const api = (): typeof window.browser.downloads => window.browser.downloads

/** When this window's UI loaded: the toolbar button shows only for downloads since then. */
const sessionStart = Date.now()
/** How long the "done" bar stays. */
const BAR_MS = 10_000

/** The download list, kept current. */
export function useDownloads(enabled: boolean): DownloadEntry[] {
  const [entries, setEntries] = useState<DownloadEntry[]>([])
  useEffect(() => {
    if (!enabled) return
    void api().list().then(setEntries)
    return api().onChanged(setEntries)
  }, [enabled])
  return entries
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`
}

function formatTime(ms: number): string {
  const d = new Date(ms)
  const today = new Date()
  const sameDay = d.toDateString() === today.toDateString()
  return sameDay
    ? d.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleString('ko-KR', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

function progressText(e: DownloadEntry): string {
  if (!e.savePath) return '저장 위치를 고르는 중…'
  const got = formatBytes(e.receivedBytes)
  if (!e.totalBytes) return `${got} 받음`
  const pct = Math.min(100, Math.floor((e.receivedBytes / e.totalBytes) * 100))
  return `${got} / ${formatBytes(e.totalBytes)} · ${pct}%${e.paused ? ' · 일시 정지됨' : ''}`
}

/** Runs "열기" and turns the result into a message (null when there's nothing to say). */
async function openEntry(id: string): Promise<string | null> {
  try {
    const result = await api().open(id)
    if (result === 'opened' || result === 'cancelled') return null
    if (result === 'missing') return '파일이 없습니다. 옮겨졌거나 삭제되었을 수 있습니다.'
    return `열지 못했습니다: ${result.error}`
  } catch (err) {
    return errorMessage(err) ?? '열지 못했습니다.'
  }
}

async function revealEntry(id: string): Promise<string | null> {
  try {
    return (await api().reveal(id)) ? null : '파일이 없습니다. 옮겨졌거나 삭제되었을 수 있습니다.'
  } catch (err) {
    return errorMessage(err) ?? '폴더를 열지 못했습니다.'
  }
}

/**
 * Toolbar button: appears once something is downloaded in this window and shows the progress of
 * running downloads as a ring (the "a download started" signal, without a popup).
 */
export function DownloadsButton({ entries, onOpen }: { entries: DownloadEntry[]; onOpen: () => void }): React.JSX.Element | null {
  const running = entries.filter((e) => e.state === 'progressing' && e.savePath)
  const recent = entries.some((e) => e.startedAt >= sessionStart && e.savePath)
  if (!running.length && !recent) return null
  const total = running.reduce((n, e) => n + e.totalBytes, 0)
  const got = running.reduce((n, e) => n + e.receivedBytes, 0)
  const known = running.length > 0 && running.every((e) => e.totalBytes > 0)
  const ratio = known && total ? Math.min(1, got / total) : running.length ? 0.25 : 1
  const r = 6.5
  const c = 2 * Math.PI * r
  const title = running.length
    ? `다운로드 ${running.length}개 진행 중${known ? ` · ${Math.floor(ratio * 100)}%` : ''} (⇧⌘J)`
    : '다운로드 (⇧⌘J)'
  return (
    <button
      className={running.length ? 'dl-button active' : 'dl-button'}
      onClick={onOpen}
      aria-label="다운로드"
      title={title}
    >
      <svg className="toolbar-icon" viewBox="0 0 16 16" aria-hidden="true">
        {running.length > 0 && (
          <>
            <circle className="dl-ring-track" cx="8" cy="8" r={r} />
            <circle
              className={known ? 'dl-ring' : 'dl-ring spin'}
              cx="8"
              cy="8"
              r={r}
              strokeDasharray={`${c * ratio} ${c}`}
              transform="rotate(-90 8 8)"
            />
          </>
        )}
        <path className="dl-arrow" d={running.length ? 'M8 4.5v6M5.5 8.2 8 10.7l2.5-2.5' : 'M8 2.5v8M4.8 7.6 8 10.8l3.2-3.2M3 13.5h10'} />
      </svg>
      {running.length > 1 && <span className="dl-count">{running.length}</span>}
    </button>
  )
}

/**
 * A row under the toolbar when a download finishes (or fails) in this window, with 열기 and
 * 폴더에서 보기 right there. It goes away by itself after a few seconds.
 */
export function DownloadBar({ entries, onShowAll }: { entries: DownloadEntry[]; onShowAll: () => void }): React.JSX.Element | null {
  const running = useRef(new Set<string>())
  const [shown, setShown] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const timer = useRef<number | undefined>(undefined)

  useEffect(() => {
    let finished: string | null = null
    for (const e of entries) {
      if (e.state === 'progressing') running.current.add(e.id)
      else if (running.current.delete(e.id) && e.state !== 'cancelled' && !finished) finished = e.id
    }
    if (finished) {
      setShown(finished)
      setMessage(null)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setShown(null), BAR_MS)
    }
  }, [entries])
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const entry = shown ? entries.find((e) => e.id === shown) : undefined
  if (!entry) return null
  const close = (): void => setShown(null)
  const keepOpen = (): void => window.clearTimeout(timer.current)
  const ok = entry.state === 'completed'

  return (
    <div className="password-bar dl-bar" role="status" onMouseEnter={keepOpen} onFocus={keepOpen}>
      <span className="password-bar-key" aria-hidden="true">
        {ok ? '✓' : '!'}
      </span>
      <span className="password-bar-text">
        {ok ? '다운로드 완료' : '다운로드 실패'}
        <span className="password-bar-detail">
          {entry.fileName}
          {ok ? ` · ${formatBytes(entry.receivedBytes)}` : ''}
        </span>
      </span>
      {message && <span className="password-bar-error">{message}</span>}
      {ok && (
        <>
          <button disabled={!entry.exists} onClick={async () => setMessage(await openEntry(entry.id))}>
            열기
          </button>
          <button disabled={!entry.exists} onClick={async () => setMessage(await revealEntry(entry.id))}>
            폴더에서 보기
          </button>
        </>
      )}
      {!ok && entry.canRetry && <button onClick={() => void api().retry(entry.id).then(close)}>다시 시도</button>}
      <button
        onClick={() => {
          close()
          onShowAll()
        }}
      >
        모든 다운로드
      </button>
      <button className="dl-bar-close" onClick={close} aria-label="닫기">
        ✕
      </button>
    </div>
  )
}

function statusLine(e: DownloadEntry): string {
  switch (e.state) {
    case 'progressing':
      return progressText(e)
    case 'completed':
      return [formatBytes(e.receivedBytes || e.totalBytes), formatTime(e.endedAt ?? e.startedAt), e.exists ? '' : '파일 없음']
        .filter(Boolean)
        .join(' · ')
    case 'cancelled':
      return `취소됨 · ${formatTime(e.endedAt ?? e.startedAt)}`
    case 'interrupted':
      return `실패 · ${formatTime(e.endedAt ?? e.startedAt)}`
  }
}

/** 다운로드 화면 (⇧⌘J): newest first, with open / show in folder / cancel / retry / remove. */
export function DownloadsPanel({ entries, onClose }: { entries: DownloadEntry[]; onClose: () => void }): React.JSX.Element {
  const [status, setStatus] = useState<string | null>(null)
  // The list from the last broadcast may predate a file being moved; check again on open.
  const [fresh, setFresh] = useState<DownloadEntry[] | null>(null)
  useEffect(() => {
    void api().list().then(setFresh)
  }, [])
  useEffect(() => setFresh(null), [entries])
  const list = fresh ?? entries
  const refresh = useCallback(() => void api().list().then(setFresh), [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const run = async (action: () => Promise<string | null>): Promise<void> => {
    try {
      const message = await action()
      setStatus(message)
      if (message) refresh()
    } catch (err) {
      setStatus(errorMessage(err) ?? '알 수 없는 오류가 발생했습니다.')
    }
  }

  const finished = list.filter((e) => e.state !== 'progressing').length

  return (
    <div className="pw-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="pw-dialog dl-dialog" role="dialog" aria-label="다운로드">
        <header>
          <span>다운로드</span>
          <span className="dl-header-actions">
            <button
              disabled={finished === 0}
              onClick={() =>
                void run(async () => {
                  await api().clear()
                  return '목록을 지웠습니다. 받은 파일은 그대로 있습니다.'
                })
              }
              title="목록만 지웁니다. 받은 파일은 지우지 않습니다."
            >
              목록 지우기
            </button>
            <button className="pw-close" onClick={onClose} aria-label="닫기">
              ✕
            </button>
          </span>
        </header>
        <div className="pw-list dl-list">
          {list.length === 0 && <p className="pw-empty">다운로드한 파일이 없습니다.</p>}
          {list.map((e) => {
            const missing = e.state === 'completed' && !e.exists
            const pct = e.totalBytes ? Math.min(100, (e.receivedBytes / e.totalBytes) * 100) : 0
            return (
              <div key={e.id} className={missing || e.state === 'cancelled' || e.state === 'interrupted' ? 'dl-row dim' : 'dl-row'} data-state={e.state}>
                <div className="dl-info">
                  <div className={missing ? 'dl-name missing' : 'dl-name'} title={e.savePath || e.fileName}>
                    {e.fileName}
                  </div>
                  <div className="dl-meta">
                    <span className={missing ? 'dl-status missing' : 'dl-status'}>{statusLine(e)}</span>
                  </div>
                  {e.state === 'progressing' && e.savePath && (
                    <div className={e.totalBytes ? 'dl-progress' : 'dl-progress unknown'}>
                      <div style={{ width: `${e.totalBytes ? pct : 30}%` }} />
                    </div>
                  )}
                  <div className="dl-url" title={e.url}>
                    {e.url}
                  </div>
                </div>
                <div className="dl-actions">
                  {e.state === 'progressing' && <button onClick={() => void api().cancel(e.id)}>취소</button>}
                  {e.state === 'completed' && (
                    <>
                      <button
                        disabled={!e.exists}
                        onClick={() => void run(() => openEntry(e.id))}
                        title={e.executable ? '실행할 수 있는 파일입니다. 열기 전에 확인합니다.' : undefined}
                      >
                        열기
                      </button>
                      <button disabled={!e.exists} onClick={() => void run(() => revealEntry(e.id))}>
                        폴더에서 보기
                      </button>
                    </>
                  )}
                  {e.canRetry && (
                    <button onClick={() => void run(async () => ((await api().retry(e.id)) ? null : '다시 받을 수 없습니다.'))}>
                      다시 시도
                    </button>
                  )}
                  {e.state !== 'progressing' && (
                    <button className="pw-close" onClick={() => void api().remove(e.id)} aria-label="목록에서 제거" title="목록에서 제거 (파일은 그대로)">
                      ✕
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
        <footer>{status ?? '목록에서 지워도 받은 파일은 지워지지 않습니다.'}</footer>
      </div>
    </div>
  )
}
