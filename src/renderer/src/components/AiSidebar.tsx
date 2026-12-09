import { useEffect, useRef, useState } from 'react'
import type { AiAgentId, AiAgentInfo, TabInfo } from '@shared/types'

interface Message {
  role: 'user' | 'assistant' | 'error'
  text: string
}

type Histories = Partial<Record<AiAgentId, Message[]>>

export function AiSidebar({ tab }: { tab: TabInfo | null }): React.JSX.Element {
  const [agents, setAgents] = useState<AiAgentInfo[]>([])
  const [agentId, setAgentId] = useState<AiAgentId>('claude')
  /** Each agent keeps its own conversation (in the UI and in the main process). */
  const [histories, setHistories] = useState<Histories>({})
  const [streaming, setStreaming] = useState<string | null>(null)
  const [input, setInput] = useState('')
  /** Test mode: the AI drives the tabs through Playwright instead of only reading the page. */
  const [testMode, setTestMode] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)

  const messages = histories[agentId] ?? []
  const current = agents.find((a) => a.id === agentId)

  useEffect(() => {
    void window.browser.ai.agents().then(({ agents, defaultAgent }) => {
      setAgents(agents)
      setAgentId(defaultAgent)
    })
  }, [])

  useEffect(() => window.browser.ai.onDelta((text) => setStreaming((s) => (s ?? '') + text)), [])

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight })
  }, [messages, streaming])

  const pending = streaming !== null

  function append(id: AiAgentId, ...add: Message[]): void {
    setHistories((h) => ({ ...h, [id]: [...(h[id] ?? []), ...add] }))
  }

  async function send(): Promise<void> {
    const question = input.trim()
    if (!question || pending) return
    const id = agentId
    setInput('')
    append(id, { role: 'user', text: question })
    setStreaming('')
    try {
      const answer = await window.browser.ai.ask(question, { agent: id, mode: testMode ? 'agent' : 'chat' })
      append(id, { role: 'assistant', text: answer })
    } catch (err) {
      // ipcRenderer.invoke wraps main-process errors: "Error invoking remote method 'ai:ask': Error: ..."
      const text = String(err instanceof Error ? err.message : err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
      append(id, { role: 'error', text })
    } finally {
      setStreaming(null)
    }
  }

  async function newChat(): Promise<void> {
    await window.browser.ai.reset()
    setHistories({})
    setStreaming(null)
  }

  return (
    <aside className="sidebar">
      <header>
        <select
          className="sidebar-agent"
          value={agentId}
          disabled={pending}
          onChange={(e) => setAgentId(e.target.value as AiAgentId)}
          title="답변할 AI (설치된 CLI를 사용자 로그인으로 실행)"
        >
          {agents.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
              {a.available ? '' : ' (미설치)'}
            </option>
          ))}
        </select>
        <span className="sidebar-page" title={tab?.url}>
          {tab?.title ?? '열린 페이지 없음'}
        </span>
        <button
          className={`sidebar-mode${testMode ? ' on' : ''}`}
          onClick={() => {
            // A mode is a separate conversation with different tools, so switching starts fresh.
            if (pending) return
            setTestMode((v) => !v)
            void newChat()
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
            {current && !current.available
              ? `${current.label} CLI를 찾지 못했습니다. ${current.setupHint}`
              : testMode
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
          placeholder={
            testMode
              ? `${current?.label ?? 'AI'}에게 테스트할 내용 입력 (Enter 전송)`
              : `${current?.label ?? 'AI'}에게 질문 (Enter 전송, Shift+Enter 줄바꿈)`
          }
          rows={3}
        />
      </form>
    </aside>
  )
}
