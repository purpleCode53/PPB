import { useEffect, useRef, useState } from 'react'
import type { TabInfo } from '@shared/types'

interface Props {
  tab: TabInfo | null
  sidebarOpen: boolean
  onToggleSidebar: () => void
}

export function Toolbar({ tab, sidebarOpen, onToggleSidebar }: Props): React.JSX.Element {
  const api = window.browser.tabs
  const [input, setInput] = useState('')
  const [editing, setEditing] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  // Follow the page URL unless the user is typing.
  useEffect(() => {
    if (!editing) setInput(tab?.url ?? '')
  }, [tab?.id, tab?.url, editing])

  // A fresh tab is ready to type into, like other browsers.
  useEffect(() => {
    if (tab?.isNewTab) inputRef.current?.focus()
  }, [tab?.id, tab?.isNewTab])

  return (
    <div className="toolbar">
      <button disabled={!tab?.canGoBack} onClick={() => tab && void api.back(tab.id)} aria-label="뒤로">
        ‹
      </button>
      <button disabled={!tab?.canGoForward} onClick={() => tab && void api.forward(tab.id)} aria-label="앞으로">
        ›
      </button>
      <button disabled={!tab} onClick={() => tab && void api.reload(tab.id)} aria-label="새로고침">
        ↻
      </button>
      <form
        className="address"
        onSubmit={(e) => {
          e.preventDefault()
          if (tab) void api.navigate(tab.id, input)
          ;(document.activeElement as HTMLElement | null)?.blur()
        }}
      >
        <input
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onFocus={(e) => {
            setEditing(true)
            e.target.select()
          }}
          onBlur={() => setEditing(false)}
          placeholder="검색어 또는 URL 입력"
          spellCheck={false}
        />
      </form>
      <button className={sidebarOpen ? 'on' : ''} onClick={onToggleSidebar} aria-label="AI 패널">
        AI
      </button>
    </div>
  )
}
