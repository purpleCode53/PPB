import { useEffect, useRef, useState } from 'react'
import type { AiAgentId, AiAgentInfo, AiEvent, AiUsage, TabInfo } from '@shared/types'
import { Markdown } from './Markdown'
import { Favicon } from './TabIcon'
import { UsageBar } from './UsageBar'

/** One row of an assistant turn, in the order the agent produced them (like Orca's transcript). */
type Block =
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'tool'; id: string; name: string; input?: unknown; status: 'running' | 'done' | 'failed'; output?: string }

type Message =
  | { role: 'user'; text: string; page?: { title: string; url: string } }
  | { role: 'assistant'; blocks: Block[]; status: 'working' | 'done' | 'stopped' }
  | { role: 'error'; text: string }

type Histories = Partial<Record<AiAgentId, Message[]>>

const SUGGESTIONS = ['이 페이지 핵심만 요약해 줘', '이 페이지에서 깨진 링크 찾아 줘', '이 페이지의 폼을 테스트해 줘']

/** Folds one streamed event into the assistant turn's rows. */
function applyEvent(blocks: Block[], ev: AiEvent): Block[] {
  const last = blocks[blocks.length - 1]
  switch (ev.type) {
    case 'text':
    case 'thinking': {
      const kind = ev.type
      if (last?.kind === kind) return [...blocks.slice(0, -1), { kind, text: last.text + ev.text }]
      if (!ev.text.trim()) return blocks // no empty rows from separators
      return [...blocks, { kind, text: ev.text }]
    }
    case 'tool-start':
      if (blocks.some((b) => b.kind === 'tool' && b.id === ev.id)) return blocks
      return [...blocks, { kind: 'tool', id: ev.id, name: ev.name, input: ev.input, status: 'running' }]
    case 'tool-end':
      return blocks.map((b) =>
        b.kind === 'tool' && b.id === ev.id ? { ...b, status: ev.ok ? 'done' : 'failed', output: ev.output } : b
      )
    case 'usage':
      return blocks // shown in the usage bar, not the transcript
  }
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** A readable label for a Playwright tool call, e.g. `클릭 · Learn more link`. */
function toolLabel(name: string, input: unknown): string {
  const a = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const el = str(a.element)
  const labels: Record<string, string> = {
    browser_snapshot: '페이지 읽기',
    browser_navigate: `이동 · ${str(a.url)}`,
    browser_navigate_back: '뒤로 가기',
    browser_click: `클릭 · ${el}`,
    browser_hover: `마우스 올리기 · ${el}`,
    browser_type: `입력 · ${el}${a.text !== undefined ? ` ← "${str(a.text)}"` : ''}`,
    browser_fill_form: '폼 입력',
    browser_select_option: `선택 · ${el}`,
    browser_press_key: `키 누르기 · ${str(a.key)}`,
    browser_wait_for: `기다리기${a.text ? ` · "${str(a.text)}"` : ''}`,
    browser_take_screenshot: '스크린샷',
    browser_tabs: `탭 · ${str(a.action)}`,
    browser_console_messages: '콘솔 확인',
    browser_network_requests: '네트워크 요청 확인',
    browser_evaluate: '스크립트 실행',
    browser_handle_dialog: '대화상자 처리',
    browser_file_upload: '파일 업로드',
    browser_drag: `끌어 놓기 · ${str(a.startElement)} → ${str(a.endElement)}`,
    browser_resize: `창 크기 · ${String(a.width ?? '')}×${String(a.height ?? '')}`,
    browser_close: '페이지 닫기'
  }
  return (labels[name] ?? name).replace(/ · $/, '')
}

function ToolRow({ block }: { block: Extract<Block, { kind: 'tool' }> }): React.JSX.Element {
  const icon = block.status === 'running' ? <span className="spinner small" /> : block.status === 'done' ? '✓' : '✕'
  const input = block.input && typeof block.input === 'object' && Object.keys(block.input).length ? block.input : null
  return (
    <details className={`tool ${block.status}`}>
      <summary>
        <span className="tool-icon">{icon}</span>
        <span className="tool-label">{toolLabel(block.name, block.input)}</span>
      </summary>
      <div className="tool-detail">
        <div className="tool-name">{block.name}</div>
        {input && <pre>{JSON.stringify(input, null, 2)}</pre>}
        {block.output && <pre className="tool-output">{block.output}</pre>}
      </div>
    </details>
  )
}

function AssistantTurn({ message }: { message: Extract<Message, { role: 'assistant' }> }): React.JSX.Element {
  const working = message.status === 'working'
  const lastBlock = message.blocks[message.blocks.length - 1]
  return (
    <div className="turn">
      {message.blocks.map((b, i) =>
        b.kind === 'text' ? (
          <Markdown key={i} text={b.text} />
        ) : b.kind === 'thinking' ? (
          <details key={i} className="thinking">
            <summary>생각</summary>
            <Markdown text={b.text} />
          </details>
        ) : (
          <ToolRow key={b.id} block={b} />
        )
      )}
      {working && (!lastBlock || lastBlock.kind !== 'text') && (
        <div className="turn-status">
          <span className="spinner small" />
          {lastBlock?.kind === 'tool' && lastBlock.status === 'running' ? '브라우저 조작 중…' : '생각 중…'}
        </div>
      )}
      {message.status === 'stopped' && <div className="turn-status">중단됨</div>}
    </div>
  )
}

export function AiSidebar({ tab }: { tab: TabInfo | null }): React.JSX.Element {
  const [agents, setAgents] = useState<AiAgentInfo[]>([])
  const [agentId, setAgentId] = useState<AiAgentId>('claude')
  /** Each agent keeps its own conversation (in the panel and in the main process). */
  const [histories, setHistories] = useState<Histories>({})
  /** Token usage per agent, for the bar under the input. */
  const [usage, setUsage] = useState<Partial<Record<AiAgentId, AiUsage>>>({})
  const [pendingAgent, setPendingAgent] = useState<AiAgentId | null>(null)
  const [input, setInput] = useState('')
  /** Whether the active tab goes with the question (the chip above the input). */
  const [includePage, setIncludePage] = useState(true)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const pendingRef = useRef<AiAgentId | null>(null)
  /** Bumped by 새 대화, so an answer cut off by the reset doesn't land in the new conversation. */
  const epochRef = useRef(0)
  /** Follow the bottom only while the user hasn't scrolled up to read. */
  const stickRef = useRef(true)

  const messages = histories[agentId] ?? []
  const current = agents.find((a) => a.id === agentId)
  const pending = pendingAgent !== null
  const hasPage = !!tab && !tab.isNewTab

  useEffect(() => {
    void window.browser.ai.agents().then(({ agents, defaultAgent }) => {
      setAgents(agents)
      setAgentId(defaultAgent)
    })
    inputRef.current?.focus()
  }, [])

  // Stream events into the turn of the agent that is answering.
  useEffect(
    () =>
      window.browser.ai.onEvent((ev) => {
        const id = pendingRef.current
        if (!id) return
        if (ev.type === 'usage') {
          setUsage((u) => ({ ...u, [id]: { ...u[id], ...ev.usage } }))
          return
        }
        setHistories((h) => {
          const list = h[id] ?? []
          const last = list[list.length - 1]
          if (last?.role !== 'assistant' || last.status !== 'working') return h
          return { ...h, [id]: [...list.slice(0, -1), { ...last, blocks: applyEvent(last.blocks, ev) }] }
        })
      }),
    []
  )

  useEffect(() => {
    const el = listRef.current
    if (el && stickRef.current) el.scrollTo({ top: el.scrollHeight })
  }, [histories, agentId])

  function update(id: AiAgentId, fn: (list: Message[]) => Message[]): void {
    setHistories((h) => ({ ...h, [id]: fn(h[id] ?? []) }))
  }

  /** Marks the agent's working turn as finished, and appends the error if there was one. */
  function finish(id: AiAgentId, status: 'done' | 'stopped', error?: string): void {
    update(id, (list) => {
      const next = list.map((m, i): Message =>
        i === list.length - 1 && m.role === 'assistant' && m.status === 'working' ? { ...m, status } : m
      )
      if (!error) return next
      // Drop an empty turn; the error explains what happened instead.
      const last = next[next.length - 1]
      const kept = last?.role === 'assistant' && last.blocks.length === 0 ? next.slice(0, -1) : next
      return [...kept, { role: 'error', text: error }]
    })
  }

  async function send(text = input): Promise<void> {
    const question = text.trim()
    if (!question || pending) return
    const id = agentId
    const withPage = includePage && hasPage
    setInput('')
    stickRef.current = true
    update(id, (list) => [
      ...list,
      { role: 'user', text: question, page: withPage && tab ? { title: tab.title, url: tab.url } : undefined },
      { role: 'assistant', blocks: [], status: 'working' }
    ])
    pendingRef.current = id
    setPendingAgent(id)
    const epoch = epochRef.current
    try {
      const result = await window.browser.ai.ask(question, { agent: id, includePage: withPage })
      if (epoch === epochRef.current) finish(id, result.stopped ? 'stopped' : 'done')
    } catch (err) {
      if (epoch !== epochRef.current) return
      // ipcRenderer.invoke wraps main-process errors: "Error invoking remote method 'ai:ask': Error: ..."
      const message = String(err instanceof Error ? err.message : err).replace(
        /^Error invoking remote method '[^']+': (Error: )?/,
        ''
      )
      finish(id, 'done', message)
    } finally {
      pendingRef.current = null
      setPendingAgent(null)
      inputRef.current?.focus()
    }
  }

  function stop(): void {
    void window.browser.ai.stop()
  }

  async function newChat(): Promise<void> {
    epochRef.current++
    await window.browser.ai.reset()
    setHistories({})
    // Plan limits belong to the account and stay; the conversation's numbers start over.
    setUsage((u) =>
      Object.fromEntries(Object.entries(u).map(([id, x]) => [id, x?.limits ? { limits: x.limits } : {}]))
    )
    inputRef.current?.focus()
  }

  const placeholder =
    current && !current.available
      ? `${current.label} CLI가 필요합니다`
      : `${current?.label ?? 'AI'}에게 묻거나 시킬 일`

  return (
    <aside className="sidebar">
      <header>
        <div className="agent-tabs" role="tablist" aria-label="AI 에이전트">
          {agents.map((a) => (
            <button
              key={a.id}
              role="tab"
              aria-selected={a.id === agentId}
              className={a.id === agentId ? 'on' : ''}
              disabled={pending && a.id !== agentId}
              onClick={() => setAgentId(a.id)}
              title={a.available ? `${a.label} CLI (내 로그인으로 실행)` : `${a.label} CLI 미설치 — ${a.setupHint}`}
            >
              <span className={`agent-dot${a.available ? ' ok' : ''}`} />
              {a.label}
            </button>
          ))}
        </div>
        <button className="sidebar-new" onClick={() => void newChat()} title="새 대화 (모든 에이전트)">
          새 대화
        </button>
      </header>

      <div
        className="messages"
        ref={listRef}
        onScroll={(e) => {
          const el = e.currentTarget
          stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
        }}
      >
        {messages.length === 0 && (
          <div className="empty">
            {current && !current.available ? (
              <p className="hint">
                {current.label} CLI를 찾지 못했습니다. {current.setupHint}
              </p>
            ) : (
              <>
                <p className="hint">
                  지금 보는 페이지에 대해 묻거나 탭에서 할 일을 시켜 보세요. 필요하면 {current?.label ?? 'AI'}가
                  브라우저를 직접 클릭·입력하며 확인합니다.
                </p>
                <div className="suggestions">
                  {SUGGESTIONS.map((s) => (
                    <button key={s} onClick={() => void send(s)} disabled={!hasPage}>
                      {s}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
        {messages.map((m, i) =>
          m.role === 'user' ? (
            <div key={i} className="msg user">
              {m.page && (
                <div className="msg-page" title={m.page.url}>
                  {m.page.title || m.page.url}
                </div>
              )}
              {m.text}
            </div>
          ) : m.role === 'assistant' ? (
            <AssistantTurn key={i} message={m} />
          ) : (
            <div key={i} className="msg error">
              {m.text}
            </div>
          )
        )}
      </div>

      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        {hasPage && tab && (
          <button
            type="button"
            className={`context-chip${includePage ? '' : ' off'}`}
            onClick={() => setIncludePage((v) => !v)}
            title={
              includePage
                ? '이 탭의 내용과 선택한 텍스트를 함께 보냅니다 (클릭하면 빼기)'
                : '페이지 없이 질문합니다 (클릭하면 포함)'
            }
          >
            {tab.favicon ? (
              <Favicon key={tab.favicon} src={tab.favicon} fallback={<span className="chip-globe">◎</span>} />
            ) : (
              <span className="chip-globe">◎</span>
            )}
            <span className="chip-title">{tab.title || tab.url}</span>
            <span className="chip-x">{includePage ? '×' : '+'}</span>
          </button>
        )}
        <div className="composer-box">
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void send()
              } else if (e.key === 'Escape' && pending) {
                e.preventDefault()
                stop()
              }
            }}
            placeholder={placeholder}
            rows={2}
          />
          {pending ? (
            <button type="button" className="composer-send stop" onClick={stop} title="중단 (Esc)" aria-label="중단">
              ■
            </button>
          ) : (
            <button
              type="submit"
              className="composer-send"
              disabled={!input.trim()}
              title="보내기 (Enter)"
              aria-label="보내기"
            >
              ↑
            </button>
          )}
        </div>
      </form>
      <UsageBar usage={usage[agentId]} />
    </aside>
  )
}
