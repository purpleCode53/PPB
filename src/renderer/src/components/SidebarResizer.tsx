import { useCallback, useEffect, useRef, useState } from 'react'

const DEFAULT_WIDTH = 380
const MIN_WIDTH = 280
/** The page keeps at least this much room next to the panel. */
const MIN_PAGE_WIDTH = 320
const STORAGE_KEY = 'ppb.sidebarWidth'
/** Arrow-key step when the handle has keyboard focus (Shift: bigger step). */
const KEY_STEP = 16

function maxWidth(windowWidth = window.innerWidth): number {
  return Math.max(MIN_WIDTH, windowWidth - MIN_PAGE_WIDTH)
}

function clamp(width: number, windowWidth = window.innerWidth): number {
  return Math.round(Math.min(Math.max(width, MIN_WIDTH), maxWidth(windowWidth)))
}

function readSaved(): number {
  try {
    const saved = Number(localStorage.getItem(STORAGE_KEY))
    if (Number.isFinite(saved) && saved > 0) return saved
  } catch {
    // Storage unavailable: start at the default.
  }
  return DEFAULT_WIDTH
}

/** The AI panel width: remembered across launches and kept within the window. */
export function useSidebarWidth(): [number, (width: number) => void, () => void] {
  // The saved width is what the user chose; the shown width also fits the current window.
  const [preferred, setPreferred] = useState(readSaved)
  const [windowWidth, setWindowWidth] = useState(window.innerWidth)

  useEffect(() => {
    const onResize = (): void => setWindowWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const save = useCallback((width: number) => {
    setPreferred(width)
    try {
      localStorage.setItem(STORAGE_KEY, String(width))
    } catch {
      // Not remembered, but the resize still applies.
    }
  }, [])

  const setWidth = useCallback((width: number) => save(clamp(width)), [save])
  const reset = useCallback(() => save(DEFAULT_WIDTH), [save])

  // A narrower window squeezes the panel; widening it again restores the chosen width.
  return [clamp(preferred, windowWidth), setWidth, reset]
}

interface Props {
  width: number
  onResize: (width: number) => void
  /** Double-click: back to the default width. */
  onReset: () => void
}

/** Drag handle on the panel's left edge. Dragging left widens the panel. */
export function SidebarResizer({ width, onResize, onReset }: Props): React.JSX.Element {
  const [dragging, setDragging] = useState(false)
  const start = useRef({ x: 0, width: 0 })

  useEffect(() => {
    document.body.classList.toggle('resizing-sidebar', dragging)
    return () => document.body.classList.remove('resizing-sidebar')
  }, [dragging])

  return (
    <div
      className={dragging ? 'sidebar-resizer dragging' : 'sidebar-resizer'}
      role="separator"
      aria-orientation="vertical"
      aria-label="AI 패널 너비 조절"
      aria-valuenow={width}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={maxWidth()}
      tabIndex={0}
      title="끌어서 너비 조절 · 두 번 클릭하면 기본 너비"
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        // Capture keeps the drag going while the pointer is over the page view.
        e.currentTarget.setPointerCapture(e.pointerId)
        start.current = { x: e.clientX, width }
        setDragging(true)
      }}
      onPointerMove={(e) => {
        if (!dragging) return
        onResize(start.current.width + (start.current.x - e.clientX))
      }}
      onPointerUp={() => setDragging(false)}
      onPointerCancel={() => setDragging(false)}
      onLostPointerCapture={() => setDragging(false)}
      onDoubleClick={onReset}
      onKeyDown={(e) => {
        const step = e.shiftKey ? KEY_STEP * 4 : KEY_STEP
        if (e.key === 'ArrowLeft') onResize(width + step)
        else if (e.key === 'ArrowRight') onResize(width - step)
        else if (e.key === 'Home') onReset()
        else return
        e.preventDefault()
      }}
    />
  )
}
