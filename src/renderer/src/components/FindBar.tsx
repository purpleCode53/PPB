import { useEffect, useRef, useState } from 'react'
import type { FindResult } from '@shared/types'

interface Props {
  /** Bumped by Cmd+F so an already-open bar refocuses and reselects its text. */
  focusToken: number
  /** A new token per Cmd+G / Cmd+Shift+G press; 0 means none yet. */
  step: { token: number; forward: boolean }
  onClose: () => void
}

/** Chrome-style find-in-page bar (Cmd+F). Lives in the layout, above the page view. */
export function FindBar({ focusToken, step, onClose }: Props): React.JSX.Element {
  const api = window.browser.find
  const [text, setText] = useState(lastQuery)
  const [result, setResult] = useState<FindResult | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => api.onResult(setResult), [api])

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [focusToken])

  // Typing starts a new search; clearing the box clears the highlights.
  useEffect(() => {
    lastQuery = text
    if (text) api.start(text, true, true)
    else {
      api.stop(false)
      setResult(null)
    }
  }, [api, text])

  useEffect(() => {
    if (step.token > 0 && lastQuery) api.start(lastQuery, step.forward, false)
  }, [api, step])

  const close = (): void => {
    api.stop(true)
    onClose()
  }

  return (
    <div className="findbar">
      <input
        ref={inputRef}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') close()
          else if (e.key === 'Enter' && text) api.start(text, !e.shiftKey, false)
        }}
        placeholder="페이지에서 찾기"
        spellCheck={false}
      />
      <span className="find-count">{text && result ? `${result.activeMatchOrdinal}/${result.matches}` : ''}</span>
      <button disabled={!text} onClick={() => api.start(text, false, false)} aria-label="이전 결과" title="이전 (⇧⌘G)">
        ⌃
      </button>
      <button disabled={!text} onClick={() => api.start(text, true, false)} aria-label="다음 결과" title="다음 (⌘G)">
        ⌄
      </button>
      <button onClick={close} aria-label="찾기 닫기" title="닫기 (Esc)">
        ×
      </button>
    </div>
  )
}

/** Kept across open/close, like Chrome, so Cmd+F shows the previous search. */
let lastQuery = ''
