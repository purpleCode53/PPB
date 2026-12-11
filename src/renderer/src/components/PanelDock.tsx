import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, RefObject } from 'react'
import './PanelDock.css'

const sides = ['left', 'right', 'top', 'bottom'] as const
type Side = (typeof sides)[number]
const labels: Record<Side, string> = {
  left: '왼쪽에 두기',
  right: '오른쪽에 두기',
  top: '위에 두기',
  bottom: '아래에 두기'
}
const storageKey = 'ppb.aiPanelDock'
const defaults = { left: 380, right: 380, top: 280, bottom: 280 }
const targetFraction = 0.22

interface DockPreference {
  side: Side
  sizes: Record<Side, number>
}

interface Limits {
  min: number
  max: number
}

const horizontalPanel = (side: Side): boolean => side === 'top' || side === 'bottom'

function readPreference(): DockPreference {
  const preference: DockPreference = { side: 'right', sizes: { ...defaults } }
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (saved) {
      if (sides.includes(saved.side)) preference.side = saved.side
      for (const side of sides) {
        const size = saved.sizes?.[side]
        if (Number.isFinite(size) && size > 0) preference.sizes[side] = size
      }
    } else {
      const legacyWidth = Number(localStorage.getItem('ppb.sidebarWidth'))
      if (Number.isFinite(legacyWidth) && legacyWidth > 0) preference.sizes.right = legacyWidth
    }
  } catch {
    // Use defaults when storage is unavailable or corrupt.
  }
  return preference
}

function clamp(size: number, { min, max }: Limits): number {
  return Math.round(Math.min(Math.max(size, min), max))
}

export function usePanelDock(area: RefObject<HTMLDivElement | null>) {
  const [preference, setPreference] = useState(readPreference)
  const [preview, setPreview] = useState<{ side: Side | null } | null>(null)
  const [space, setSpace] = useState({ width: window.innerWidth, height: window.innerHeight })

  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    const measure = (): void => {
      const { width, height } = el.getBoundingClientRect()
      setSpace((prev) => prev.width === width && prev.height === height ? prev : { width, height })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    measure()
    return () => observer.disconnect()
  }, [area])

  const limitsFor = (side: Side): Limits => {
    if (horizontalPanel(side)) {
      const max = Math.max(0, Math.floor(space.height - 100))
      return { min: Math.min(190, max), max }
    }
    const max = Math.max(0, Math.floor(space.width - 320))
    return { min: Math.min(280, max), max }
  }
  const save = (next: DockPreference): void => {
    setPreference(next)
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
    } catch {
      // Keep the current window usable even when storage is unavailable.
    }
  }
  const { side, sizes } = preference
  const limits = limitsFor(side)
  const resize = (size: number): void => save({
    side,
    sizes: { ...sizes, [side]: clamp(size, limits) }
  })
  const move = (side: Side): void => save({ side, sizes })

  const targetAt = (x: number, y: number): Side | null => {
    const rect = area.current?.getBoundingClientRect()
    if (!rect || x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return null
    const distances = {
      left: x - rect.left,
      right: rect.right - x,
      top: y - rect.top,
      bottom: rect.bottom - y
    }
    let target: Side | null = null
    for (const edge of sides) {
      const extent = horizontalPanel(edge) ? rect.height : rect.width
      if (distances[edge] <= extent * targetFraction &&
          (target === null || distances[edge] < distances[target])) target = edge
    }
    return target
  }

  return {
    side,
    size: clamp(sizes[side], limits),
    limits,
    resize,
    reset: () => save({ side, sizes: { ...sizes, [side]: defaults[side] } }),
    move,
    preview,
    setPreview,
    targetAt,
    previewSize: preview?.side ? clamp(sizes[preview.side], limitsFor(preview.side)) : 0
  }
}

export function PanelDockControl({ dock }: { dock: ReturnType<typeof usePanelDock> }): React.JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false)
  const wrapper = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const pointer = useRef<{ id: number; x: number; y: number } | null>(null)
  const dragged = useRef(false)
  const { preview, setPreview } = dock

  useLayoutEffect(() => {
    if (menuOpen) wrapper.current?.querySelector<HTMLButtonElement>('[aria-current=true]')?.focus()
  }, [menuOpen])

  useEffect(() => {
    if (!menuOpen) return
    const dismiss = (event: PointerEvent | FocusEvent): void => {
      if (!wrapper.current?.contains(event.target as Node)) setMenuOpen(false)
    }
    document.addEventListener('pointerdown', dismiss)
    document.addEventListener('focusin', dismiss)
    return () => {
      document.removeEventListener('pointerdown', dismiss)
      document.removeEventListener('focusin', dismiss)
    }
  }, [menuOpen])

  useEffect(() => {
    if (!preview) return
    const cancel = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || !pointer.current) return
      event.preventDefault()
      const { id } = pointer.current
      pointer.current = null
      if (button.current?.hasPointerCapture(id)) button.current.releasePointerCapture(id)
      setPreview(null)
    }
    window.addEventListener('keydown', cancel)
    return () => window.removeEventListener('keydown', cancel)
  }, [preview !== null, setPreview])

  const endDrag = (id: number): void => {
    if (pointer.current?.id !== id) return
    pointer.current = null
    setPreview(null)
  }

  return (
    <div className="panel-dock-control" ref={wrapper} onKeyDown={(event) => {
      if (event.key === 'Escape' && menuOpen) {
        event.preventDefault()
        event.stopPropagation()
        setMenuOpen(false)
        button.current?.focus()
      }
    }}>
      <button
        ref={button}
        type="button"
        className="panel-dock-grip"
        aria-label="AI 패널 위치"
        aria-expanded={menuOpen}
        title="끌어서 AI 패널 이동 · 클릭하면 위치 선택"
        onClick={(event) => {
          if (event.detail === 0 || !dragged.current) setMenuOpen((open) => !open)
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary) return
          dragged.current = false
          pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY }
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={(event) => {
          const start = pointer.current
          if (!start || start.id !== event.pointerId) return
          if (!dragged.current && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 6) return
          dragged.current = true
          setMenuOpen(false)
          const side = dock.targetAt(event.clientX, event.clientY)
          setPreview((current) => current?.side === side ? current : { side })
        }}
        onPointerUp={(event) => {
          if (pointer.current?.id !== event.pointerId) return
          if (dragged.current) {
            const side = dock.targetAt(event.clientX, event.clientY)
            if (side) dock.move(side)
          }
          endDrag(event.pointerId)
        }}
        onPointerCancel={(event) => endDrag(event.pointerId)}
        onLostPointerCapture={(event) => endDrag(event.pointerId)}
      >
        <span aria-hidden="true" />
      </button>
      {menuOpen && (
        <div className="panel-dock-menu" role="group" aria-label="AI 패널 배치">
          {sides.map((side) => (
            <button key={side} type="button" aria-current={dock.side === side ? true : undefined} onClick={() => {
              dock.move(side)
              setMenuOpen(false)
              button.current?.focus()
            }}>
              {labels[side]}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function PanelDockPreview({ side, size }: { side: Side | null; size: number }): React.JSX.Element {
  return (
    <div className="panel-dock-preview" aria-hidden="true">
      {side && <div className="panel-dock-placement" data-edge={side} style={{ '--drop-size': `${size}px` } as CSSProperties} />}
      {sides.map((edge) => (
        <div className="panel-dock-target" key={edge} data-edge={edge} data-active={edge === side}>
          {labels[edge]}
        </div>
      ))}
    </div>
  )
}
