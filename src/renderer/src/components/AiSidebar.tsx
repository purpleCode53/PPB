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
  /** Test mode: the AI drives the tabs through Playwright instead of only reading the page. */
  const [agent, setAgent] = useState(false)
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
      const answer = await window.browser.ai.ask(question, agent ? 'agent' : 'chat')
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
        <button
          className={`sidebar-mode${agent ? ' on' : ''}`}
          onClick={() => {
            // Each mode is a separate conversation, so switching starts fresh.
            if (pending) return
            setAgent((v) => !v)
            setMessages([])
          }}
          disabled={pending}
          title="테스트 모드: AI가 Playwright로 탭을 직접 조작해 페이지를 테스트합니다"
        >
          테스트
        </button>
        <button className="sidebar-new" onClick={() => void newChat()} title="새 대화">
          새 대화
        </button>
      </header>
      <div className="messages" ref={listRef}>
        {messages.length === 0 && !pending && (
          <p className="hint">
            {agent
              ? '테스트 모드: AI가 탭을 직접 클릭·입력하며 확인합니다. 예) "로그인 폼 검증 메시지 테스트해 줘", "이 페이지의 깨진 링크 찾아 줘"'
              : '현재 페이지에 대해 질문해 보세요.'}
          </p>
        )}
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
          placeholder={agent ? '테스트할 내용 입력 (Enter 전송)' : '질문 입력 (Enter 전송, Shift+Enter 줄바꿈)'}
          rows={3}
        />
      </form>
    </aside>
  )
}
