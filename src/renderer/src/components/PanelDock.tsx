import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { CSSProperties, RefObject } from 'react'
import './PanelDock.css'
import type { MessageKey } from '@shared/i18n'
import { useT } from '../i18n'

const sides = ['left', 'right', 'top', 'bottom'] as const
type Side = (typeof sides)[number]
const labels: Record<Side, MessageKey> = {
  left: 'dock.left',
  right: 'dock.right',
  top: 'dock.top',
  bottom: 'dock.bottom'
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
    if (!rect || !rect.width || !rect.height ||
        x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null
    const distances = {
      left: (x - rect.left) / rect.width,
      right: (rect.right - x) / rect.width,
      top: (y - rect.top) / rect.height,
      bottom: (rect.bottom - y) / rect.height
    }
    let target: Side | null = null
    for (const edge of sides) {
      if (distances[edge] <= targetFraction &&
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
  const t = useT()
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
        aria-label={t('dock.grip')}
        aria-expanded={menuOpen}
        title={t('dock.gripTitle')}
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
      <span className="panel-dock-status" role="status">
        {preview && (preview.side ? t(labels[preview.side]) : t('dock.keep'))}
      </span>
      {menuOpen && (
        <div className="panel-dock-menu" role="group" aria-label={t('dock.menu')}>
          {sides.map((side) => (
            <button key={side} type="button" aria-current={dock.side === side ? true : undefined} onClick={() => {
              dock.move(side)
              setMenuOpen(false)
              button.current?.focus()
            }}>
              {t(labels[side])}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function PanelDockPreview({ side, size }: { side: Side; size: number }): React.JSX.Element {
  return (
    <div className="panel-dock-preview" aria-hidden="true">
      <div className="panel-dock-placement" data-edge={side} style={{ '--drop-size': `${size}px` } as CSSProperties} />
    </div>
  )
}
