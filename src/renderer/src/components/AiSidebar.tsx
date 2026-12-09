import { useState } from 'react'
import type { TabInfo } from '@shared/types'

interface Message {
  role: 'user' | 'assistant'
  text: string
}

export function AiSidebar({ tab }: { tab: TabInfo | null }): React.JSX.Element {
  const [messages, setMessages] = useState<Message[]>([])
  const [input, setInput] = useState('')
  const [pending, setPending] = useState(false)

  async function send(): Promise<void> {
    const question = input.trim()
    if (!question || pending) return
    setInput('')
    setMessages((m) => [...m, { role: 'user', text: question }])
    setPending(true)
    try {
      const answer = await window.browser.ai.ask(question)
      setMessages((m) => [...m, { role: 'assistant', text: answer }])
    } catch (err) {
      setMessages((m) => [...m, { role: 'assistant', text: `오류: ${String(err)}` }])
    } finally {
      setPending(false)
    }
  }

  return (
    <aside className="sidebar">
      <header>
        <strong>AI</strong>
        <span className="sidebar-page" title={tab?.url}>
          {tab?.title ?? '열린 페이지 없음'}
        </span>
      </header>
      <div className="messages">
        {messages.length === 0 && <p className="hint">현재 페이지에 대해 질문해 보세요.</p>}
        {messages.map((m, i) => (
          <div key={i} className={`msg ${m.role}`}>
            {m.text}
          </div>
        ))}
        {pending && <div className="msg assistant">…</div>}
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
