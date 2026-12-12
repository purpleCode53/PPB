import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MAX_LIVE_OVERVIEW, type OverviewCell, type TabsState } from '@shared/types'
import { TabIcon } from './TabIcon'
import { useT } from '../i18n'

interface Props {
  state: TabsState
  onClose: () => void
  /** False while something sits on top (the capture preview), which then gets the keys. */
  keyboard: boolean
  /** False while HTML has to show above the cards (a dialog, a menu): the live pages step aside. */
  live: boolean
}

/** Object URL per tab id; undefined while loading, null when the page could not be captured. */
type Thumbs = Record<number, string | null>

/**
 * All tabs at a glance (Cmd+Shift+\ or the toolbar button). Each card fully in view shows its
 * tab's real page, scaled down and usable (scroll, play, type, click); the main process places
 * the native page views over the cards' preview areas. Other cards show a snapshot.
 * The title row (or Enter) opens a tab, × closes one, arrow keys move the selection, Esc goes back.
 */
export function TabOverview({ state, onClose, keyboard, live }: Props): React.JSX.Element {
  const t = useT()
  const api = window.browser.tabs
  const [thumbs, setThumbs] = useState<Thumbs>({})
  const [selected, setSelected] = useState(state.activeId)
  const gridRef = useRef<HTMLDivElement>(null)
  /** Tabs whose page is on its card right now. */
  const [liveIds, setLiveIds] = useState<ReadonlySet<number>>(() => new Set())
  const liveRef = useRef(live)
  liveRef.current = live

  /** Tells the main process which cards show their page, and where: cards fully inside the grid's view. */
  const report = useCallback(() => {
    const grid = gridRef.current
    if (!grid) return
    const cells: OverviewCell[] = []
    if (liveRef.current) {
      const view = grid.getBoundingClientRect()
      for (const slot of grid.querySelectorAll<HTMLElement>('.overview-thumb[data-id]')) {
        if (cells.length >= MAX_LIVE_OVERVIEW) break
        const r = slot.getBoundingClientRect()
        if (r.width < 1 || r.top < view.top - 1 || r.bottom > view.bottom + 1) continue
        const x = Math.round(r.left)
        const y = Math.round(r.top)
        cells.push({ id: Number(slot.dataset.id), x, y, width: Math.round(r.right) - x, height: Math.round(r.bottom) - y })
      }
    }
    api.setOverviewLayout(cells)
    setLiveIds((prev) => {
      const next = new Set(cells.map((c) => c.id))
      return next.size === prev.size && [...next].every((id) => prev.has(id)) ? prev : next
    })
  }, [api])

  // After every render (cards added, closed, moved), and as the grid scrolls or resizes.
  useLayoutEffect(report)
  useEffect(() => {
    const grid = gridRef.current
    if (!grid) return
    let frame = 0
    const schedule = (): void => {
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0
        report()
      })
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(grid)
    grid.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
      grid.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
    }
  }, [report])
  // Closing the overview puts the active tab back in the page area.
  useEffect(() => () => api.setOverviewLayout(null), [api])
  // Clicking into a card's page selects that card.
  useEffect(() => api.onOverviewFocus((id) => setSelected(id)), [api])

  // Snapshot once on open; cards closed meanwhile just drop out of `state.tabs`.
  useEffect(() => {
    let urls: string[] = []
    let cancelled = false
    void api.thumbnails().then((list) => {
      if (cancelled) return
      const next: Thumbs = {}
      for (const { id, jpeg } of list) {
        if (!jpeg) {
          next[id] = null
          continue
        }
        const url = URL.createObjectURL(new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }))
        urls.push(url)
        next[id] = url
      }
      setThumbs(next)
    })
    return () => {
      cancelled = true
      urls.forEach((u) => URL.revokeObjectURL(u))
      urls = []
    }
  }, [api])

  // Keep a valid selection as tabs close (or Cmd+1..9 switches tabs underneath).
  const ids = state.tabs.map((t) => t.id)
  const current = selected !== null && ids.includes(selected) ? selected : state.activeId
  useEffect(() => {
    gridRef.current?.querySelector<HTMLElement>(`[data-id="${current}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [current])

  const open = (id: number): void => {
    void api.activate(id)
    onClose()
  }
  const close = (id: number): void => {
    // Select the card that takes its place (the previous one when closing the last card),
    // and pull focus back from the × button, which is about to disappear.
    const index = ids.indexOf(id)
    const neighbour = ids[index + 1] ?? ids[index - 1]
    if (neighbour !== undefined) setSelected(neighbour)
    gridRef.current?.focus()
    // Closing the last tab closes the window, like Cmd+W.
    void api.close(id)
  }

  useEffect(() => {
    gridRef.current?.focus()
  }, [])

  /** Number of cards per row, read from the laid-out grid. */
  const columns = (): number => {
    const grid = gridRef.current
    if (!grid) return 1
    return Math.max(1, getComputedStyle(grid).gridTemplateColumns.split(' ').length)
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.defaultPrevented || isTyping(e.target)) return
    const index = current === null ? -1 : ids.indexOf(current)
    const move = (delta: number): void => {
      const next = Math.min(ids.length - 1, Math.max(0, index + delta))
      if (ids[next] !== undefined) setSelected(ids[next])
      e.preventDefault()
    }
    if (e.key === 'Escape') onClose()
    else if (e.key === 'Enter' && current !== null) open(current)
    else if (e.key === 'ArrowRight') move(1)
    else if (e.key === 'ArrowLeft') move(-1)
    else if (e.key === 'ArrowDown') move(columns())
    else if (e.key === 'ArrowUp') move(-columns())
    else if ((e.key === 'Backspace' || e.key === 'Delete') && current !== null) {
      // Pinned tabs stay, as with Cmd+W.
      if (!state.tabs.find((t) => t.id === current)?.pinned) close(current)
    }
  }

  // On the window rather than the overview element, so the keys keep working wherever focus
  // ended up (e.g. on <body> after a clicked × button is removed).
  const onKeyDownRef = useRef(onKeyDown)
  onKeyDownRef.current = onKeyDown
  useEffect(() => {
    if (!keyboard) return
    const listener = (e: KeyboardEvent): void => onKeyDownRef.current(e)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [keyboard])

  return (
    <div className="overview" role="dialog" aria-label={t('overview.label')}>
      <header className="overview-header">
        <span>{t('overview.count', { count: state.tabs.length })}</span>
        <span className="overview-hint">{t('overview.liveHint')}</span>
        <button onClick={onClose} aria-label={t('overview.close')} title={t('overview.closeTitle')}>
          ✕
        </button>
      </header>
      <div className="overview-grid" ref={gridRef} tabIndex={0}>
        {state.tabs.map((tab) => {
          const thumb = thumbs[tab.id]
          const isLive = liveIds.has(tab.id)
          return (
            <div
              key={tab.id}
              data-id={tab.id}
              className={[
                'overview-card',
                tab.id === state.activeId ? 'active' : '',
                tab.id === current ? 'selected' : ''
              ].join(' ')}
              onClick={() => open(tab.id)}
              onMouseEnter={() => setSelected(tab.id)}
              title={tab.url || tab.title}
            >
              <div className={isLive ? 'overview-thumb live' : 'overview-thumb'} data-id={tab.id}>
                {isLive ? null : thumb ? (
                  <img src={thumb} alt="" draggable={false} />
                ) : (
                  <span className="overview-thumb-empty">{thumb === null ? tab.title : ''}</span>
                )}
              </div>
              <div className="overview-label" title={t('overview.openTab', { title: tab.title })}>
                <TabIcon favicon={tab.favicon} loading={tab.isLoading} />
                <span className="overview-title">{tab.title}</span>
                {tab.pinned ? (
                  <svg className="overview-pin" viewBox="0 0 16 16" role="img" aria-label={t('overview.pinned')}>
                    <path d="M6 2h4l-.6 4.2L12 8.5V10H8.6L8 14.5 7.4 10H4V8.5l2.6-2.3z" fill="currentColor" />
                  </svg>
                ) : (
                  <button
                    className="overview-close"
                    onClick={(e) => {
                      e.stopPropagation()
                      close(tab.id)
                    }}
                    aria-label={t('overview.closeTab', { title: tab.title })}
                  >
                    ×
                  </button>
                )}
              </div>
            </div>
          )
        })}
        <button
          className="overview-card overview-new"
          onClick={() => {
            void api.create()
            onClose()
          }}
          aria-label={t('tabs.new')}
        >
          +
        </button>
      </div>
    </div>
  )
}

/** Typing in the address bar or the AI input keeps its keys (arrows, Backspace, ...). */
function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  return target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'
}
