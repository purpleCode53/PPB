import { useEffect, useRef, useState } from 'react'
import type { TabInfo } from '@shared/types'

interface Message {
  role: 'user' | 'assistant' | 'error'
  text: string
}

export function AiSidebar({ tab }: { tab: TabInfo | null }): React.JSX.Element {
  const [messages, setMessages] = useState<Message[]>([])
  const [streaming, setStreaming] = useState<string | null>(null)
  const [input, setInput] = useState('')
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => window.browser.ai.onDelta((text) => setStreaming((s) => (s ?? '') + text)), [])

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
  }, [messages, streaming])

  const pending = streaming !== null

  async function send(): Promise<void> {
    const question = input.trim()
    if (!question || pending) return
    setInput('')
    setMessages((m) => [...m, { role: 'user', text: question }])
    setStreaming('')
    try {
      const answer = await window.browser.ai.ask(question)
      setMessages((m) => [...m, { role: 'assistant', text: answer }])
    } catch (err) {
      // ipcRenderer.invoke wraps main-process errors: "Error invoking remote method 'ai:ask': Error: ..."
      const text = String(err instanceof Error ? err.message : err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
      setMessages((m) => [...m, { role: 'error', text }])
    } finally {
      setStreaming(null)
    }
  }

  async function newChat(): Promise<void> {
    await window.browser.ai.reset()
    setMessages([])
    setStreaming(null)
  }

  return (
    <aside className="sidebar">
      <header>
        <strong>AI</strong>
        <span className="sidebar-page" title={tab?.url}>
          {tab?.title ?? '열린 페이지 없음'}
        </span>
        <button className="sidebar-new" onClick={() => void newChat()} title="새 대화">
          새 대화
        </button>
      </header>
      <div className="messages" ref={listRef}>
        {messages.length === 0 && !pending && <p className="hint">현재 페이지에 대해 질문해 보세요.</p>}
        {messages.map((m, i) => (
          <div key={i} className={`msg ${m.role}`}>
            {m.text}
          </div>
        ))}
        {pending && <div className="msg assistant">{streaming || '…'}</div>}
      </div>
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void send()
            }
          }}
          placeholder="질문 입력 (Enter 전송, Shift+Enter 줄바꿈)"
          rows={3}
        />
      </form>
    </aside>
  )
}
