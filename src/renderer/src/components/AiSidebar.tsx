import { Fragment, useEffect, useRef, useState } from 'react'
import {
  MAX_ASK_TABS,
  type AiAgentId,
  type AiAgentInfo,
  type AiAttachment,
  type AiEvent,
  type AiUsage,
  type TabInfo
} from '@shared/types'
import { Markdown } from './Markdown'
import { Favicon } from './TabIcon'
import { UsageBar } from './UsageBar'
import { useSlashCommands } from './SlashCommands'
import { AttachmentChips, AttachmentThumb } from './AiAttachments'
import { ConfirmCard, useConfirmations } from './ConfirmCard'
import { ModelSelect, useAiModels } from './AiModelPicker'
import { MODEL_TEXT, modelLabel } from '@shared/aiModels'

/** One row of an assistant turn, in the order the agent produced them (like Orca's transcript). */
type Block =
  | { kind: 'text'; text: string }
  | { kind: 'thinking'; text: string }
  | { kind: 'tool'; id: string; name: string; input?: unknown; status: 'running' | 'done' | 'failed'; output?: string }
  /** The agent's tab arrived on a site; `known` = one of the user's tabs' sites or an approved one. */
  | { kind: 'site'; origin: string; url: string; known: boolean }
  /** Something about this answer the user should know (e.g. a new conversation for the new model). */
  | { kind: 'notice'; text: string }

type Message =
  /** `model`: the model it was sent to, so the transcript shows where the model changed. */
  | { role: 'user'; text: string; pages?: { title: string; url: string }[]; images?: Uint8Array[]; model?: string }
  | { role: 'assistant'; blocks: Block[]; status: 'working' | 'done' | 'stopped' | 'taken-over' }
  | { role: 'error'; text: string }

type Histories = Partial<Record<AiAgentId, Message[]>>

const SUGGESTIONS = ['이 페이지 핵심만 요약해 줘', '이 페이지에서 깨진 링크 찾아 줘', '이 페이지의 폼을 테스트해 줘']
const MULTI_SUGGESTIONS = ['선택한 탭들을 표로 비교해 줘', '탭마다 핵심을 한 줄씩 요약해 줘', '공통점과 차이점을 정리해 줘']

/** Shown on a chip whose tab is still loading: its text may not make it in (only URL and title go). */
function LoadingMark(): React.JSX.Element {
  return (
    <span className="chip-loading" title="로딩 중: 2.5초 안에 읽지 못하면 주소와 제목만 보냅니다">
      로딩 중
    </span>
  )
}

/** A tab's icon for chips and the tab picker. */
function ChipIcon({ tab }: { tab: TabInfo }): React.JSX.Element {
  const globe = <span className="chip-globe">◎</span>
  return tab.favicon ? <Favicon key={tab.favicon} src={tab.favicon} fallback={globe} /> : globe
}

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
    case 'site':
      return [...blocks, { kind: 'site', origin: ev.origin, url: ev.url, known: ev.known }]
    case 'notice':
      return [...blocks, { kind: 'notice', text: ev.text }]
    case 'usage':
      return blocks // shown in the usage bar, not the transcript
  }
}

/** Whether the user message at `index` went to another model than the one before it in this conversation. */
function modelChanged(messages: Message[], index: number): boolean {
  const message = messages[index]
  if (message.role !== 'user' || !message.model) return false
  for (let i = index - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role === 'user') return !!m.model && m.model !== message.model
  }
  return false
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
        ) : b.kind === 'notice' ? (
          <div key={i} className="turn-status" role="status">
            {b.text}
          </div>
        ) : b.kind === 'site' ? (
          <div key={i} className={`site-row${b.known ? '' : ' new'}`} title={b.url}>
            <span className="tool-icon">↪</span>
            <span className="tool-label">
              {b.known ? '사이트' : '새 사이트'} · {b.origin}
            </span>
          </div>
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
      {message.status === 'taken-over' && (
        <div className="turn-status">멈춤 · 에이전트가 브라우저를 놓았습니다. 탭을 직접 조작할 수 있습니다.</div>
      )}
    </div>
  )
}

interface SidebarProps {
  dockControl: React.ReactNode
  tab: TabInfo | null
  tabs: TabInfo[]
  /** Captures waiting to go with the next question (from the capture preview's "AI에게 묻기"). */
  attachments?: AiAttachment[]
  onAttachmentsChange?: (attachments: AiAttachment[]) => void
  /** Bumped to move focus to the input (after attaching a capture). */
  focusToken?: number
  /** Bumped when 멈추기 was pressed outside the panel (the toolbar), so the turn shows it. */
  takeOverToken?: number
  /** The agent answering (it may be driving the tabs), or null. */
  onBusyChange?: (agent: string | null) => void
}

export function AiSidebar({
  dockControl,
  tab,
  tabs,
  attachments = [],
  onAttachmentsChange,
  focusToken = 0,
  takeOverToken = 0,
  onBusyChange
}: SidebarProps): React.JSX.Element {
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
  /** Other tabs the user added to go with the question ("+ 탭"). They stay until removed or closed. */
  const [extraIds, setExtraIds] = useState<number[]>([])
  const [pickerOpen, setPickerOpen] = useState(false)
  const pickerRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const pendingRef = useRef<AiAgentId | null>(null)
  /** Bumped by 새 대화, so an answer cut off by the reset doesn't land in the new conversation. */
  const epochRef = useRef(0)
  /** Follow the bottom only while the user hasn't scrolled up to read. */
  const stickRef = useRef(true)
  /** Set by 멈추기, so the stopped turn says the browser is the user's now. */
  const takenOverRef = useRef(false)
  const [confirms, dropConfirm] = useConfirmations()
  const models = useAiModels()

  const slash = useSlashCommands(input, setInput, inputRef)
  const messages = histories[agentId] ?? []
  const current = agents.find((a) => a.id === agentId)
  const pending = pendingAgent !== null
  const hasPage = !!tab && !tab.isNewTab
  const activeSent = includePage && hasPage
  /** Added tabs still open and showing a page. The active one is shown by its own chip instead. */
  const extras = extraIds
    .map((id) => tabs.find((t) => t.id === id))
    .filter((t): t is TabInfo => !!t && !t.isNewTab && !(activeSent && t.id === tab?.id))
  const sentCount = extras.length + (activeSent ? 1 : 0)
  /** Tabs the picker offers: open pages not already going with the question. */
  const pickable = tabs.filter((t) => !t.isNewTab && t.id !== tab?.id && !extraIds.includes(t.id))
  const canAdd = pickable.length > 0 && sentCount < MAX_ASK_TABS

  // Forget added tabs once they are closed.
  useEffect(() => {
    setExtraIds((ids) => {
      const open = ids.filter((id) => tabs.some((t) => t.id === id))
      return open.length === ids.length ? ids : open
    })
  }, [tabs])

  // Close the tab picker on a click outside it or Escape.
  useEffect(() => {
    if (!pickerOpen) return
    const onDown = (e: MouseEvent): void => {
      if (!pickerRef.current?.contains(e.target as Node)) setPickerOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setPickerOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [pickerOpen])

  function addTab(id: number): void {
    setExtraIds((ids) => (ids.includes(id) ? ids : [...ids, id]))
    setPickerOpen(false)
    inputRef.current?.focus()
  }

  function removeTab(id: number): void {
    setExtraIds((ids) => ids.filter((x) => x !== id))
  }

  const imagesBlocked = attachments.length > 0 && current?.images === false

  const busyLabel = pendingAgent ? (agents.find((a) => a.id === pendingAgent)?.label ?? pendingAgent) : null
  useEffect(() => {
    onBusyChange?.(busyLabel)
  }, [busyLabel, onBusyChange])

  useEffect(() => {
    if (takeOverToken) takenOverRef.current = true
  }, [takeOverToken])

  useEffect(() => {
    void window.browser.ai.agents().then(({ agents, defaultAgent }) => {
      setAgents(agents)
      setAgentId(defaultAgent)
    })
    inputRef.current?.focus()
  }, [])

  // Page translation follows the agent picked here.
  useEffect(() => window.translate.setAgent(agentId), [agentId])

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

  useEffect(() => {
    if (focusToken) inputRef.current?.focus()
  }, [focusToken])

  function removeAttachment(id: number): void {
    void window.browser.capture.discardAttachment(id)
    onAttachmentsChange?.(attachments.filter((a) => a.id !== id))
  }

  function update(id: AiAgentId, fn: (list: Message[]) => Message[]): void {
    setHistories((h) => ({ ...h, [id]: fn(h[id] ?? []) }))
  }

  /** Marks the agent's working turn as finished, and appends the error if there was one. */
  function finish(id: AiAgentId, status: 'done' | 'stopped' | 'taken-over', error?: string): void {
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
    if (!question || pending || imagesBlocked) return
    const id = agentId
    const withPage = activeSent
    const sent = [...(withPage && tab ? [tab] : []), ...extras].slice(0, MAX_ASK_TABS)
    setInput('')
    setPickerOpen(false)
    const images = attachments
    if (images.length) onAttachmentsChange?.([])
    stickRef.current = true
    update(id, (list) => [
      ...list,
      {
        role: 'user',
        text: question,
        pages: sent.length ? sent.map((t) => ({ title: t.title, url: t.url })) : undefined,
        images: images.length ? images.map((a) => a.thumbnail) : undefined,
        model: modelLabel(models?.[id])
      },
      { role: 'assistant', blocks: [], status: 'working' }
    ])
    pendingRef.current = id
    setPendingAgent(id)
    takenOverRef.current = false
    const epoch = epochRef.current
    try {
      const result = await window.browser.ai.ask(question, {
        agent: id,
        includePage: withPage,
        tabIds: extras.map((t) => t.id),
        attachments: images.map((a) => a.id)
      })
      if (epoch === epochRef.current) finish(id, takenOverRef.current ? 'taken-over' : result.stopped ? 'stopped' : 'done')
    } catch (err) {
      if (epoch !== epochRef.current) return
      if (takenOverRef.current) return finish(id, 'taken-over')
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

  /** 멈추기: cut the agent off the browser now and leave the tab to the user. */
  function takeOver(): void {
    takenOverRef.current = true
    void window.browser.ai.takeOver()
  }

  async function newChat(): Promise<void> {
    epochRef.current++
    await window.browser.ai.reset() // also drops unsent attachments in the main process
    setHistories({})
    onAttachmentsChange?.([])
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
        {dockControl}
        <button className="sidebar-commands" onClick={slash.openManager} title="저장된 / 명령 관리">
          / 명령
        </button>
        <button className="sidebar-new" onClick={() => void newChat()} title="새 대화 (모든 에이전트)">
          새 대화
        </button>
      </header>

      <div className="conversation">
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
                    {(sentCount > 1 ? MULTI_SUGGESTIONS : SUGGESTIONS).map((s) => (
                      <button key={s} onClick={() => void send(s)} disabled={sentCount === 0}>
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
              <Fragment key={i}>
                {modelChanged(messages, i) && <div className="model-change">{MODEL_TEXT.changedInChat(m.model ?? '')}</div>}
                <div className="msg user">
                  {m.pages?.map((p, j) => (
                    <div key={j} className="msg-page" title={p.url}>
                      {p.title || p.url}
                    </div>
                  ))}
                  {m.images && (
                    <div className="msg-images">
                      {m.images.map((png, j) => (
                        <AttachmentThumb key={j} png={png} alt="첨부한 캡처" />
                      ))}
                    </div>
                  )}
                  {m.text}
                </div>
              </Fragment>
            ) : m.role === 'assistant' ? (
              <AssistantTurn key={i} message={m} />
            ) : (
              <div key={i} className="msg error">
                {m.text}
                {i === messages.length - 1 && models?.[agentId].model && !models[agentId].lockedByEnv && !pending && (
                  <div className="msg-actions">
                    <button type="button" onClick={() => void window.browser.aiModels.set(agentId, null)}>
                      {MODEL_TEXT.revert}
                    </button>
                  </div>
                )}
              </div>
            )
          )}
        </div>

        {confirms.length > 0 && (
          <div className="confirm-stack">
            {confirms.map((r) => (
              <ConfirmCard key={r.id} request={r} onDone={() => dropConfirm(r.id)} onTakeOver={takeOver} />
            ))}
          </div>
        )}
      </div>

      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault()
          void send()
        }}
      >
        {busyLabel && (
          <div className="agent-driving">
            <span>{busyLabel}가 답변 중 · 브라우저를 조작할 수 있습니다</span>
            <button type="button" onClick={takeOver} title="에이전트를 바로 멈추고 브라우저를 직접 조작합니다 (■ 중단과 달리 브라우저 연결도 끊음)">
              멈추고 직접 하기
            </button>
          </div>
        )}
        <div className="context-chips">
          {hasPage && tab && (
            <button
              type="button"
              className={`context-chip${includePage ? '' : ' off'}`}
              onClick={() => setIncludePage((v) => !v)}
              title={
                includePage
                  ? '지금 보는 탭의 내용과 선택한 텍스트를 함께 보냅니다 (클릭하면 빼기)'
                  : '지금 보는 탭 없이 질문합니다 (클릭하면 포함)'
              }
            >
              <ChipIcon tab={tab} />
              <span className="chip-title">{tab.title || tab.url}</span>
              {tab.isLoading && <LoadingMark />}
              <span className="chip-x">{includePage ? '×' : '+'}</span>
            </button>
          )}
          {extras.map((t) => (
            <button
              key={t.id}
              type="button"
              className="context-chip added"
              onClick={() => removeTab(t.id)}
              title={`${t.title || t.url} — 함께 보내는 탭 (클릭하면 빼기)`}
            >
              <ChipIcon tab={t} />
              <span className="chip-title">{t.title || t.url}</span>
              {t.isLoading && <LoadingMark />}
              <span className="chip-x">×</span>
            </button>
          ))}
          {(canAdd || pickerOpen) && (
            <div className="tab-picker-anchor" ref={pickerRef}>
              <button
                type="button"
                className="context-chip add"
                onClick={() => setPickerOpen((v) => !v)}
                aria-haspopup="listbox"
                aria-expanded={pickerOpen}
                title={`다른 탭도 함께 보내기 (최대 ${MAX_ASK_TABS}개)`}
              >
                + 탭
              </button>
              {pickerOpen && (
                <div className="tab-picker" role="listbox" aria-label="함께 보낼 탭">
                  {pickable.length === 0 || !canAdd ? (
                    <div className="tab-picker-empty">
                      {canAdd ? '추가할 다른 탭이 없습니다' : `한 번에 ${MAX_ASK_TABS}개 탭까지 보낼 수 있습니다`}
                    </div>
                  ) : (
                    pickable.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        role="option"
                        aria-selected={false}
                        className="tab-picker-item"
                        onClick={() => addTab(t.id)}
                        title={t.url}
                      >
                        <ChipIcon tab={t} />
                        <span className="chip-title">{t.title || t.url}</span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="composer-controls">
          <div className="agent-tabs" role="tablist" aria-label="AI 에이전트">
            {agents.map((a) => (
              <button
                key={a.id}
                type="button"
                role="tab"
                aria-selected={a.id === agentId}
                disabled={pending && a.id !== agentId}
                onClick={() => setAgentId(a.id)}
                title={a.available ? `${a.label} CLI (내 로그인으로 실행)` : `${a.label} CLI 미설치 — ${a.setupHint}`}
              >
                <span className={`agent-dot${a.available ? ' ok' : ''}`} />
                {a.label}
              </button>
            ))}
          </div>
          <ModelSelect agent={agentId} agentLabel={current?.label ?? agentId} state={models?.[agentId]} busy={pendingAgent === agentId} compact />
          <AttachmentChips
            attachments={attachments}
            onRemove={removeAttachment}
            unsupported={imagesBlocked ? `${current?.label}는 이미지를 받을 수 없습니다. 다른 에이전트를 고르거나 첨부를 빼 주세요.` : undefined}
          />
        </div>
        <div className="composer-box">
          {slash.menu}
          <textarea
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (slash.handleKey(e)) return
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
              disabled={!input.trim() || imagesBlocked}
              title="보내기 (Enter)"
              aria-label="보내기"
            >
              ↑
            </button>
          )}
        </div>
      </form>
      <UsageBar usage={usage[agentId]} />
      {slash.manager}
    </aside>
  )
}
