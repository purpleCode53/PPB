import { useEffect, useRef, useState } from 'react'

interface Props {
  side: 'left' | 'right' | 'top' | 'bottom'
  size: number
  limits: { min: number; max: number }
  onResize: (size: number) => void
  onReset: () => void
}

export function SidebarResizer({ side, size, limits, onResize, onReset }: Props): React.JSX.Element {
  const horizontal = side === 'top' || side === 'bottom'
  const direction = side === 'left' || side === 'top' ? 1 : -1
  const dimension = horizontal ? '높이' : '너비'
  const [dragging, setDragging] = useState(false)
  const start = useRef<{ id: number; position: number; size: number } | null>(null)

  useEffect(() => {
    if (!dragging) return
    document.body.dataset.panelResizing = horizontal ? 'height' : 'width'
    return () => { delete document.body.dataset.panelResizing }
  }, [dragging, horizontal])

  const stop = (): void => {
    start.current = null
    setDragging(false)
  }

  return (
    <div
      className={dragging ? 'sidebar-resizer dragging' : 'sidebar-resizer'}
      role="separator"
      aria-orientation={horizontal ? 'horizontal' : 'vertical'}
      aria-label={`AI 패널 ${dimension} 조절`}
      aria-valuenow={size}
      aria-valuemin={limits.min}
      aria-valuemax={limits.max}
      tabIndex={0}
      title={`끌어서 ${dimension} 조절 · 두 번 클릭하면 기본 ${dimension}`}
      onPointerDown={(event) => {
        if (event.button !== 0 || !event.isPrimary) return
        event.preventDefault()
        event.currentTarget.focus()
        event.currentTarget.setPointerCapture(event.pointerId)
        start.current = { id: event.pointerId, position: horizontal ? event.clientY : event.clientX, size }
        setDragging(true)
      }}
      onPointerMove={(event) => {
        const origin = start.current
        if (origin?.id !== event.pointerId) return
        const position = horizontal ? event.clientY : event.clientX
        onResize(origin.size + direction * (position - origin.position))
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 64 : 16
        if (event.key === (horizontal ? 'ArrowUp' : 'ArrowLeft')) onResize(size - direction * step)
        else if (event.key === (horizontal ? 'ArrowDown' : 'ArrowRight')) onResize(size + direction * step)
        else if (event.key === 'Home') onReset()
        else return
        event.preventDefault()
      }}
    />
  )
}
