import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { TabsState } from '@shared/types'
import { TabBar } from './components/TabBar'
import { Toolbar } from './components/Toolbar'
import { AiSidebar } from './components/AiSidebar'

export function App(): React.JSX.Element {
  const [state, setState] = useState<TabsState>({ tabs: [], activeId: null })
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const contentRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void window.browser.tabs.getState().then(setState)
    return window.browser.tabs.onState(setState)
  }, [])

  // The page itself is a native WebContentsView; keep it aligned with the empty content area.
  useLayoutEffect(() => {
    const el = contentRef.current
    if (!el) return
    const report = (): void => {
      const r = el.getBoundingClientRect()
      window.browser.layout.setContentBounds({
        x: Math.round(r.x),
        y: Math.round(r.y),
        width: Math.round(r.width),
        height: Math.round(r.height)
      })
    }
    const observer = new ResizeObserver(report)
    observer.observe(el)
    window.addEventListener('resize', report)
    report()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', report)
    }
  }, [])

  const active = state.tabs.find((t) => t.id === state.activeId) ?? null

  return (
    <div className="app">
      <TabBar state={state} />
      <Toolbar tab={active} sidebarOpen={sidebarOpen} onToggleSidebar={() => setSidebarOpen((v) => !v)} />
      <div className="main">
        <div className="content" ref={contentRef} />
        {sidebarOpen && <AiSidebar tab={active} />}
      </div>
    </div>
  )
}
