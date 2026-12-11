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
import { modelLabel } from '@shared/aiModels'
import type { MessageKey } from '@shared/i18n'
import { t, useLanguage, useT } from '../i18n'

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

/** Starter questions; sent as the user's own words, so they are in the UI language. */
const SUGGESTIONS: MessageKey[] = ['ai.suggestSummary', 'ai.suggestBrokenLinks', 'ai.suggestTestForms']
const MULTI_SUGGESTIONS: MessageKey[] = ['ai.suggestCompareTable', 'ai.suggestOneLineEach', 'ai.suggestCommonDiff']

/** Shown on a chip whose tab is still loading: its text may not make it in (only URL and title go). */
function LoadingMark(): React.JSX.Element {
  const t = useT()
  return (
    <span className="chip-loading" title={t('ai.loadingTitle')}>
      {t('ai.loading')}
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
  const label = (): string | null => {
    switch (name) {
      case 'browser_snapshot': return t('tool.snapshot')
      case 'browser_navigate': return t('tool.navigate', { url: str(a.url) })
      case 'browser_navigate_back': return t('tool.navigateBack')
      case 'browser_click': return t('tool.click', { element: el })
      case 'browser_hover': return t('tool.hover', { element: el })
      case 'browser_type':
        return a.text !== undefined ? t('tool.typeText', { element: el, text: str(a.text) }) : t('tool.type', { element: el })
      case 'browser_fill_form': return t('tool.fillForm')
      case 'browser_select_option': return t('tool.select', { element: el })
      case 'browser_press_key': return t('tool.pressKey', { key: str(a.key) })
      case 'browser_wait_for': return a.text ? t('tool.waitText', { text: str(a.text) }) : t('tool.wait')
      case 'browser_take_screenshot': return t('tool.screenshot')
      case 'browser_tabs': return t('tool.tabs', { action: str(a.action) })
      case 'browser_console_messages': return t('tool.console')
      case 'browser_network_requests': return t('tool.network')
      case 'browser_evaluate': return t('tool.evaluate')
      case 'browser_handle_dialog': return t('tool.dialog')
      case 'browser_file_upload': return t('tool.upload')
      case 'browser_drag': return t('tool.drag', { from: str(a.startElement), to: str(a.endElement) })
      case 'browser_resize': return t('tool.resize', { width: String(a.width ?? ''), height: String(a.height ?? '') })
      case 'browser_close': return t('tool.close')
      default: return null
    }
  }
  return (label() ?? name).replace(/ · $/, '')
}

function ToolRow({ block }: { block: Extract<Block, { kind: 'tool' }> }): React.JSX.Element {
  const t = useT()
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
  const t = useT()
  const working = message.status === 'working'
  const lastBlock = message.blocks[message.blocks.length - 1]
  return (
    <div className="turn">
      {message.blocks.map((b, i) =>
        b.kind === 'text' ? (
          <Markdown key={i} text={b.text} />
        ) : b.kind === 'thinking' ? (
          <details key={i} className="thinking">
            <summary>{t('ai.thinking')}</summary>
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
              {b.known ? t('ai.site') : t('ai.newSite')} · {b.origin}
            </span>
          </div>
        ) : (
          <ToolRow key={b.id} block={b} />
        )
      )}
      {working && (!lastBlock || lastBlock.kind !== 'text') && (
        <div className="turn-status">
          <span className="spinner small" />
          {lastBlock?.kind === 'tool' && lastBlock.status === 'running' ? t('ai.drivingBrowser') : t('ai.thinkingNow')}
        </div>
      )}
      {message.status === 'stopped' && <div className="turn-status">{t('ai.stopped')}</div>}
      {message.status === 'taken-over' && (
        <div className="turn-status">{t('ai.takenOver')}</div>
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
  const t = useT()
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

  // Setup hints come from the main process in the UI language: fetch them again when it changes.
  const language = useLanguage()
  const firstLanguage = useRef(language)
  useEffect(() => {
    if (language === firstLanguage.current) return
    void window.browser.ai.agents().then(({ agents }) => setAgents(agents))
  }, [language])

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
        model: modelLabel(models?.[id], t('model.default'))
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
      ? t('ai.needsCli', { agent: current.label })
      : t('ai.placeholder', { agent: current?.label ?? 'AI' })

  return (
    <aside className="sidebar">
      <header>
        {dockControl}
        <button className="sidebar-commands" onClick={slash.openManager} title={t('ai.commandsTitle')}>
          {t('ai.commands')}
        </button>
        <button className="sidebar-new" onClick={() => void newChat()} title={t('ai.newChatTitle')}>
          {t('ai.newChat')}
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
                  {t('ai.cliNotFound', { agent: current.label, hint: current.setupHint })}
                </p>
              ) : (
                <>
                  <p className="hint">
                    {t('ai.emptyHint', { agent: current?.label ?? 'AI' })}
                  </p>
                  <div className="suggestions">
                    {(sentCount > 1 ? MULTI_SUGGESTIONS : SUGGESTIONS).map((key) => (
                      <button key={key} onClick={() => void send(t(key))} disabled={sentCount === 0}>
                        {t(key)}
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
                {modelChanged(messages, i) && <div className="model-change">{t('model.changedInChat', { model: m.model ?? '' })}</div>}
                <div className="msg user">
                  {m.pages?.map((p, j) => (
                    <div key={j} className="msg-page" title={p.url}>
                      {p.title || p.url}
                    </div>
                  ))}
                  {m.images && (
                    <div className="msg-images">
                      {m.images.map((png, j) => (
                        <AttachmentThumb key={j} png={png} alt={t('ai.attachedCapture')} />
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
                      {t('model.revert')}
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
            <span>{t('ai.answering', { agent: busyLabel })}</span>
            <button type="button" onClick={takeOver} title={t('ai.takeOverTitle')}>
              {t('ai.takeOver')}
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
                  ? t('ai.chipIncluded')
                  : t('ai.chipExcluded')
              }
            >
              <ChipIcon tab={tab} />
              <span className="chip-title">{tab.title || tab.url}</span>
              {tab.isLoading && <LoadingMark />}
              <span className="chip-x">{includePage ? '×' : '+'}</span>
            </button>
          )}
          {extras.map((extra) => (
            <button
              key={extra.id}
              type="button"
              className="context-chip added"
              onClick={() => removeTab(extra.id)}
              title={t('ai.chipAdded', { title: extra.title || extra.url })}
            >
              <ChipIcon tab={extra} />
              <span className="chip-title">{extra.title || extra.url}</span>
              {extra.isLoading && <LoadingMark />}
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
                title={t('ai.addTabTitle', { max: MAX_ASK_TABS })}
              >
                {t('ai.addTab')}
              </button>
              {pickerOpen && (
                <div className="tab-picker" role="listbox" aria-label={t('ai.tabPicker')}>
                  {pickable.length === 0 || !canAdd ? (
                    <div className="tab-picker-empty">
                      {canAdd ? t('ai.noOtherTabs') : t('ai.maxTabs', { max: MAX_ASK_TABS })}
                    </div>
                  ) : (
                    pickable.map((option) => (
                      <button
                        key={option.id}
                        type="button"
                        role="option"
                        aria-selected={false}
                        className="tab-picker-item"
                        onClick={() => addTab(option.id)}
                        title={option.url}
                      >
                        <ChipIcon tab={option} />
                        <span className="chip-title">{option.title || option.url}</span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="composer-controls">
          <div className="agent-tabs" role="tablist" aria-label={t('ai.agents')}>
            {agents.map((a) => (
              <button
                key={a.id}
                type="button"
                role="tab"
                aria-selected={a.id === agentId}
                disabled={pending && a.id !== agentId}
                onClick={() => setAgentId(a.id)}
                title={a.available ? t('ai.agentAvailable', { agent: a.label }) : t('ai.agentMissing', { agent: a.label, hint: a.setupHint })}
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
            unsupported={imagesBlocked ? t('ai.imagesUnsupported', { agent: current?.label ?? '' }) : undefined}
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
            <button type="button" className="composer-send stop" onClick={stop} title={t('ai.stopTitle')} aria-label={t('ai.stop')}>
              ■
            </button>
          ) : (
            <button
              type="submit"
              className="composer-send"
              disabled={!input.trim() || imagesBlocked}
              title={t('ai.sendTitle')}
              aria-label={t('ai.send')}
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
