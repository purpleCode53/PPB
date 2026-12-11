import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { HistoryEntry } from '@shared/history'
import { TabIcon } from './TabIcon'
import { errorMessage } from '../errorMessage'
import './HistoryView.css'

interface Props {
  onClose: () => void
  /** Bumped when Cmd+Y is pressed while the view is open: focus the search box again. */
  focusToken: number
}

/** Entries fetched per page ("더 보기" loads the next). */
const PAGE = 300

interface Day {
  key: string
  label: string
  /** Local midnight of this day and of the next (the range "이 날짜 삭제" removes). */
  from: number
  to: number
  entries: HistoryEntry[]
}

const timeFormat = new Intl.DateTimeFormat('ko-KR', { hour: '2-digit', minute: '2-digit', hour12: false })
const dateFormat = new Intl.DateTimeFormat('ko-KR', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' })

function startOfDay(t: number): Date {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d
}

function dayLabel(start: Date): string {
  const today = startOfDay(Date.now())
  const yesterday = new Date(today)
  yesterday.setDate(today.getDate() - 1)
  if (start.getTime() === today.getTime()) return `오늘 - ${dateFormat.format(start)}`
  if (start.getTime() === yesterday.getTime()) return `어제 - ${dateFormat.format(start)}`
  return dateFormat.format(start)
}

/** Groups entries (already newest first) by local calendar day. */
function groupByDay(entries: HistoryEntry[]): Day[] {
  const days: Day[] = []
  for (const entry of entries) {
    const start = startOfDay(entry.visitedAt)
    const key = start.toISOString()
    let day = days[days.length - 1]
    if (!day || day.key !== key) {
      const next = new Date(start)
      next.setDate(start.getDate() + 1)
      day = { key, label: dayLabel(start), from: start.getTime(), to: next.getTime(), entries: [] }
      days.push(day)
    }
    day.entries.push(entry)
  }
  return days
}

function displayUrl(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '')
}

/**
 * 방문 기록 (Cmd+Y): visits grouped by day, newest first, with search and deletion.
 * Drawn in the UI window like the password manager; App hides the page view while it is open.
 */
export function HistoryView({ onClose, focusToken }: Props): React.JSX.Element {
  const api = window.browser.history
  const [query, setQuery] = useState('')
  const [entries, setEntries] = useState<HistoryEntry[] | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [limit, setLimit] = useState(PAGE)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [status, setStatus] = useState<string | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  const load = useCallback(() => {
    void api.query({ text: query, limit }).then((page) => {
      setEntries(page.entries)
      setHasMore(page.hasMore)
    })
  }, [api, query, limit])

  useEffect(() => {
    load()
    return api.onChange(load)
  }, [api, load])

  // A new search starts from the first page.
  useEffect(() => setLimit(PAGE), [query])

  // Selections of entries that are gone (deleted, or filtered out) don't count.
  useEffect(() => {
    if (!entries) return
    setSelected((s) => {
      if (s.size === 0) return s
      const ids = new Set(entries.map((e) => e.id))
      const kept = [...s].filter((id) => ids.has(id))
      return kept.length === s.size ? s : new Set(kept)
    })
  }, [entries])

  useEffect(() => {
    searchRef.current?.focus()
    searchRef.current?.select()
  }, [focusToken])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const days = useMemo(() => groupByDay(entries ?? []), [entries])

  const run = async (action: () => Promise<string | null>): Promise<void> => {
    try {
      setStatus(await action())
    } catch (err) {
      setStatus(errorMessage(err) ?? '알 수 없는 오류가 발생했습니다.')
    }
  }

  const open = (entry: HistoryEntry, e: React.MouseEvent): void => {
    e.preventDefault()
    const newTab = e.button === 1 || e.metaKey || e.ctrlKey
    void run(async () => {
      await api.open(entry.url, newTab ? 'new-tab' : 'current')
      if (!newTab) onClose()
      return newTab ? '새 탭에서 열었습니다.' : null
    })
  }

  const toggle = (id: string): void =>
    setSelected((s) => {
      const next = new Set(s)
      if (!next.delete(id)) next.add(id)
      return next
    })

  const removeSelected = (): Promise<void> =>
    run(async () => {
      const ids = [...selected]
      if (!ids.length) return null
      await api.remove(ids)
      setSelected(new Set())
      return `${ids.length}개 항목을 삭제했습니다.`
    })

  /** Without a search: the whole day. While searching: only that day's matches. */
  const removeDay = (day: Day): Promise<void> =>
    run(async () => {
      const searching = query.trim() !== ''
      const what = searching ? `${day.label}의 검색된 기록 ${day.entries.length}개를` : `${day.label}의 방문 기록을 모두`
      if (!window.confirm(`${what} 삭제할까요?`)) return null
      if (searching) await api.remove(day.entries.map((e) => e.id))
      else await api.removeRange(day.from, day.to)
      return '삭제했습니다.'
    })

  const clearAll = (): Promise<void> =>
    run(async () => {
      if (!window.confirm('전체 방문 기록을 지울까요? 되돌릴 수 없습니다.')) return null
      await api.clear()
      return '전체 방문 기록을 지웠습니다.'
    })

  return (
    <div className="pw-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="pw-dialog history-dialog" role="dialog" aria-label="방문 기록">
        <header>
          <span>방문 기록</span>
          <button className="pw-close" onClick={onClose} aria-label="닫기">
            ✕
          </button>
        </header>
        <div className="history-toolbar">
          <input
            ref={searchRef}
            className="pw-search history-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="방문 기록 검색 (제목, 주소)"
            autoFocus
            spellCheck={false}
          />
          <button disabled={selected.size === 0} onClick={() => void removeSelected()}>
            선택 삭제{selected.size ? ` (${selected.size})` : ''}
          </button>
          <button className="danger" disabled={!entries?.length && !query} onClick={() => void clearAll()}>
            전체 방문 기록 지우기
          </button>
        </div>
        <div className="history-list">
          {entries && entries.length === 0 && (
            <p className="pw-empty">{query.trim() ? '검색 결과가 없습니다.' : '방문 기록이 없습니다.'}</p>
          )}
          {days.map((day) => (
            <section className="history-day" key={day.key}>
              <h3>
                <span>{day.label}</span>
                <button className="history-day-remove" onClick={() => void removeDay(day)}>
                  {query.trim() ? '이 날짜 검색 결과 삭제' : '이 날짜 기록 삭제'}
                </button>
              </h3>
              {day.entries.map((entry) => (
                <div className={selected.has(entry.id) ? 'history-row selected' : 'history-row'} key={entry.id}>
                  <input
                    type="checkbox"
                    checked={selected.has(entry.id)}
                    onChange={() => toggle(entry.id)}
                    aria-label="선택"
                  />
                  <span className="history-time">{timeFormat.format(entry.visitedAt)}</span>
                  <a
                    className="history-link"
                    href={entry.url}
                    title={entry.url}
                    onClick={(e) => open(entry, e)}
                    // Middle click: `auxclick`; stop the default autoscroll on mousedown.
                    onAuxClick={(e) => e.button === 1 && open(entry, e)}
                    onMouseDown={(e) => e.button === 1 && e.preventDefault()}
                  >
                    <TabIcon favicon={entry.favicon} loading={false} />
                    <span className="history-title">{entry.title || displayUrl(entry.url)}</span>
                    <span className="history-url">{displayUrl(entry.url)}</span>
                  </a>
                  <button
                    className="history-remove"
                    onClick={() => void run(async () => (await api.remove([entry.id]), null))}
                    aria-label="기록에서 삭제"
                    title="기록에서 삭제"
                  >
                    ✕
                  </button>
                </div>
              ))}
            </section>
          ))}
          {hasMore && (
            <button className="history-more" onClick={() => setLimit((n) => n + PAGE)}>
              더 보기
            </button>
          )}
        </div>
        <footer>{status && <span className="pw-status">{status}</span>}</footer>
      </div>
    </div>
  )
}
