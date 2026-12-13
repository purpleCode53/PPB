import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { spawnCli } from '../cliProcesses'
import { mkdirSync } from 'node:fs'
import { createInterface } from 'node:readline'
import {
  busyMessage,
  toolName,
  toolOutput,
  type AiEvent,
  type AiProvider,
  type AskRequest,
  type AskResult,
  type BrowserMcpFactory,
  type ToolReviewer
} from './provider'
import type { AiUsageLimit } from '@shared/types'
import { isValidModel } from '@shared/aiModels'
import { cliEnv, findCli } from './findCli'
import { SYSTEM_PROMPT, TurnBuilder } from './prompts'
import { BLOCKED_PLAYWRIGHT_TOOLS } from '../automation/playwrightMcp'
import { t } from '../i18n'

export interface CliAgentOptions {
  /** Absolute path to the executable; auto-detected when unset. */
  path?: string
  /**
   * The model the user picked for this agent, read before each message (undefined = the CLI's
   * default). A change applies from the next message and keeps the conversation.
   */
  model: () => string | undefined
  /** The CLI refused the model on use (not found / not available to the account): it leaves the picker. */
  onModelRefused?: (model: string) => void
  /** Working directory for the CLI process; kept outside the project so nothing is written into the repo. */
  workDir: string
  /** The MCP server that lets the agent operate the browser's tabs. */
  browserMcp: BrowserMcpFactory
  /** Decides each tool call before it runs (PPB's safety rules; may ask the user). */
  reviewTool: ToolReviewer
}

interface Pending {
  resolve: (result: AskResult) => void
  reject: (err: Error) => void
  onEvent: (event: AiEvent) => void
  stopped: boolean
  /** The model this turn runs on ('' = CLI default), for a readable error when the CLI refuses it. */
  model: string
  /** The CLI answered with its synthetic "model not found" message. */
  modelError?: boolean
}

/** How long the CLI may take to answer a control request (set_model). */
const CONTROL_TIMEOUT_MS = 10_000

/** How long a stop waits for the CLI to wind the turn down before the process is killed. */
const STOP_GRACE_MS = 4000

/**
 * Talks to the user's own Claude Code CLI (`claude -p` in stream-json mode), so it runs on the
 * user's Claude login. One long-lived process per conversation; restarts on demand.
 */
export class ClaudeCliProvider implements AiProvider {
  private proc: ChildProcessWithoutNullStreams | null = null
  private starting: Promise<ChildProcessWithoutNullStreams> | null = null
  private pending: Pending | null = null
  private readonly turns = new TurnBuilder()
  private stderrTail = ''
  private nextControlId = 1
  /** The conversation's token totals; the CLI reports each turn separately. */
  private totals = { input: 0, output: 0 }
  /** The model the CLI runs (from its `init` line), to pick its context window from `modelUsage`. */
  private model: string | null = null
  /** The model PPB asked the running process for ('' = CLI default); compared with the setting each message. */
  private appliedModel = ''
  private readonly controls = new Map<string, { resolve: (response: any) => void; timer: NodeJS.Timeout }>()

  constructor(private readonly options: CliAgentOptions) {}

  async ask({ question, pages, activeTabId, images, onEvent }: AskRequest): Promise<AskResult> {
    if (this.pending) throw new Error(busyMessage())
    const model = checkedModel(this.options.model())
    let proc = await this.ensureProcess()
    if (this.pending) throw new Error(busyMessage())
    if (model !== this.appliedModel) proc = await this.switchModel(proc, model, onEvent)
    if (this.pending) throw new Error(busyMessage())
    const text = this.turns.build(question, pages, activeTabId)
    // stream-json takes Messages API content: images as base64 blocks before the text.
    const content = images?.length
      ? [
          ...images.map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } })),
          { type: 'text', text }
        ]
      : text
    return new Promise<AskResult>((resolve, reject) => {
      this.pending = { resolve, reject, onEvent, stopped: false, model }
      proc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n')
    })
  }

  /**
   * A new model for the running conversation: the control protocol's `set_model` changes it in
   * place, so the conversation goes on (`set_model` without a model goes back to the default).
   * A CLI without `set_model` gets a new process, i.e. a new conversation, and the panel says so.
   */
  private async switchModel(
    proc: ChildProcessWithoutNullStreams,
    model: string,
    onEvent: (event: AiEvent) => void
  ): Promise<ChildProcessWithoutNullStreams> {
    const response = await this.control(proc, { subtype: 'set_model', ...(model ? { model } : {}) })
    if (this.proc !== proc) throw new Error(t('ai.conversationReset'))
    if (response?.subtype === 'success') {
      this.appliedModel = model
      return proc
    }
    const error = String(response?.error ?? 'no answer')
    if (response?.error_code === 'not_found' || /not found/i.test(error)) {
      if (model) this.options.onModelRefused?.(model)
      throw new Error(t('model.unavailable', { model: model || t('model.default'), detail: error }))
    }
    // This CLI can't switch in place: start over with the new model.
    console.warn('[claude] set_model failed, restarting:', error)
    this.reset()
    onEvent({ type: 'notice', text: t('model.restarted') })
    return this.ensureProcess()
  }

  /** Sends a control request to the CLI and waits for its control_response (undefined on timeout). */
  private control(proc: ChildProcessWithoutNullStreams, request: object): Promise<any> {
    const request_id = `ppb-${this.nextControlId++}`
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.controls.delete(request_id)
        resolve(undefined)
      }, CONTROL_TIMEOUT_MS)
      this.controls.set(request_id, { resolve, timer })
      proc.stdin.write(JSON.stringify({ type: 'control_request', request_id, request }) + '\n')
    })
  }

  stop(): void {
    const pending = this.pending
    const proc = this.proc
    if (!pending || !proc || pending.stopped) return
    pending.stopped = true
    // The SDK control protocol: the CLI ends the turn and still sends its `result` line.
    const request_id = `ppb-${this.nextControlId++}`
    proc.stdin.write(JSON.stringify({ type: 'control_request', request_id, request: { subtype: 'interrupt' } }) + '\n')
    setTimeout(() => {
      if (this.pending !== pending) return
      // The CLI didn't wind down; drop the process (and with it the conversation).
      this.pending = null
      pending.resolve({ stopped: true })
      this.kill()
      this.turns.forget()
    }, STOP_GRACE_MS)
  }

  reset(): void {
    this.kill()
    this.turns.forget()
  }

  /** A new process means a new conversation: start the totals over. */
  private forgetUsage(): void {
    this.totals = { input: 0, output: 0 }
  }

  dispose(): void {
    this.kill()
  }

  private ensureProcess(): Promise<ChildProcessWithoutNullStreams> {
    if (this.proc) return Promise.resolve(this.proc)
    this.starting ??= this.start().finally(() => {
      this.starting = null
    })
    return this.starting
  }

  private async start(): Promise<ChildProcessWithoutNullStreams> {
    const bin = findCli('claude', this.options.path)
    if (!bin) {
      throw new Error(
        t('ai.claudeNotFound')
      )
    }
    // The only tools: Playwright MCP attached to PPB's own tabs.
    const server = await this.options.browserMcp()

    const args = [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      // No built-in tools (files, shell, web) and no user/project settings, hooks or MCP servers.
      '--tools', '',
      '--strict-mcp-config',
      '--setting-sources', '',
      // Browsing conversations aren't written to ~/.claude session history.
      '--no-session-persistence',
      '--system-prompt', SYSTEM_PROMPT,
      '--mcp-config', JSON.stringify({ mcpServers: { browser: server } }),
      // Every tool call is approved by PPB over the control protocol (can_use_tool), with the
      // same rules as Codex's approvals: risky ones wait for the user (src/main/safety).
      '--permission-prompt-tool', 'stdio',
      // Already hidden by mcp-filter; denied here too as a second layer.
      '--disallowedTools', ...BLOCKED_PLAYWRIGHT_TOOLS.map((t) => `mcp__browser__${t}`)
    ]
    // Read once more: the setting may have changed while the browser MCP started.
    const model = checkedModel(this.options.model())
    if (model) args.push('--model', model)

    mkdirSync(this.options.workDir, { recursive: true })
    const proc = spawnCli(bin, args, { cwd: this.options.workDir, env: cliEnv(bin) })
    this.proc = proc
    this.appliedModel = model
    this.stderrTail = ''
    this.forgetUsage()

    createInterface({ input: proc.stdout }).on('line', (line) => this.handleLine(line))
    proc.stderr.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString()).slice(-2000)
    })
    proc.on('error', (err) => this.onExit(proc, t('ai.cliLaunchFailed', { cli: 'Claude', message: err.message })))
    proc.on('exit', (code, signal) => {
      const detail = this.stderrTail.trim()
      this.onExit(proc, `${t('ai.cliExited', { cli: 'Claude', code: String(code ?? signal) })}${detail ? `: ${detail}` : ''}`)
    })
    return proc
  }

  private handleLine(line: string): void {
    let msg: {
      type?: string
      subtype?: string
      event?: any
      message?: { content?: unknown }
      is_error?: boolean
      result?: string
      errors?: string[]
      model?: string
      usage?: any
      modelUsage?: Record<string, { contextWindow?: number }>
      total_cost_usd?: number
      rate_limit_info?: any
      request_id?: string
      request?: any
      response?: any
      error?: string
    }
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg.type === 'system' && msg.subtype === 'init' && msg.model) this.model = msg.model
    if (msg.type === 'control_request' && msg.request_id) {
      this.answerControl(msg.request_id, msg.request)
      return
    }
    if (msg.type === 'control_response') {
      const id = msg.response?.request_id
      const waiting = typeof id === 'string' ? this.controls.get(id) : undefined
      if (waiting) {
        this.controls.delete(id)
        clearTimeout(waiting.timer)
        waiting.resolve(msg.response)
      }
      return
    }
    const pending = this.pending
    if (!pending) return
    const emit = pending.onEvent

    if (msg.type === 'rate_limit_event') {
      const limits = claudeLimits(msg.rate_limit_info)
      if (limits.length) emit({ type: 'usage', usage: { limits } })
    } else if (msg.type === 'stream_event') {
      const delta = msg.event?.type === 'content_block_delta' ? msg.event.delta : null
      if (delta?.type === 'text_delta') emit({ type: 'text', text: String(delta.text ?? '') })
      else if (delta?.type === 'thinking_delta') emit({ type: 'thinking', text: String(delta.thinking ?? '') })
    } else if (msg.type === 'assistant' && msg.error === 'model_not_found') {
      // The CLI's own "issue with the selected model" reply; the result line carries its text.
      pending.modelError = true
    } else if (msg.type === 'assistant' && Array.isArray(msg.message?.content)) {
      // The complete assistant message: tool calls arrive here with their full input.
      for (const block of msg.message.content as any[]) {
        if (block?.type === 'tool_use') {
          emit({ type: 'tool-start', id: String(block.id), name: toolName(String(block.name ?? 'tool')), input: block.input })
        }
      }
    } else if (msg.type === 'user' && Array.isArray(msg.message?.content)) {
      for (const block of msg.message.content as any[]) {
        if (block?.type === 'tool_result') {
          emit({ type: 'tool-end', id: String(block.tool_use_id), ok: !block.is_error, output: toolOutput(block.content) })
        }
      }
    } else if (msg.type === 'result') {
      this.emitUsage(msg, emit)
      this.pending = null
      if (pending.stopped) pending.resolve({ stopped: true })
      else if (msg.is_error || msg.subtype !== 'success') {
        const detail = msg.result || msg.errors?.join('\n') || t('ai.cliError', { cli: 'Claude', detail: String(msg.subtype) })
        if (pending.modelError && pending.model) this.options.onModelRefused?.(pending.model)
        pending.reject(
          new Error(pending.modelError ? t('model.unavailable', { model: pending.model || t('model.default'), detail }) : detail)
        )
      } else pending.resolve({ stopped: false })
    }
  }

  /** The CLI asks the host: tool approvals go to PPB's rules; nothing else is supported. */
  private answerControl(requestId: string, request: any): void {
    const proc = this.proc
    const reply = (response: object): void => {
      if (this.proc === proc && proc) proc.stdin.write(JSON.stringify({ type: 'control_response', response: { request_id: requestId, ...response } }) + '\n')
    }
    if (request?.subtype !== 'can_use_tool') {
      reply({ subtype: 'error', error: `PPB does not support ${request?.subtype}` })
      return
    }
    const input = request.input ?? {}
    this.options.reviewTool(String(request.tool_name ?? ''), input).then(
      (answer) =>
        reply({
          subtype: 'success',
          response: answer.allow
            ? { behavior: 'allow', updatedInput: input }
            : { behavior: 'deny', message: answer.reason ?? 'The user declined this action in PPB.' }
        }),
      (err: Error) => reply({ subtype: 'success', response: { behavior: 'deny', message: err.message } })
    )
  }

  /** Folds a turn's `result` usage into the conversation totals and reports them. */
  private emitUsage(
    msg: { usage?: any; modelUsage?: Record<string, { contextWindow?: number }>; total_cost_usd?: number },
    emit: (event: AiEvent) => void
  ): void {
    const u = msg.usage
    if (!u || typeof u !== 'object') return
    const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
    const input = (x: any): number => n(x?.input_tokens) + n(x?.cache_creation_input_tokens) + n(x?.cache_read_input_tokens)
    this.totals.input += input(u)
    this.totals.output += n(u.output_tokens)
    // The last API call of the turn holds the whole conversation so far.
    const iterations = Array.isArray(u.iterations) ? u.iterations : []
    const last = iterations[iterations.length - 1] ?? u
    const windows = Object.entries(msg.modelUsage ?? {})
    const contextWindow =
      (this.model && msg.modelUsage?.[this.model]?.contextWindow) ||
      Math.max(0, ...windows.map(([, m]) => n(m.contextWindow))) ||
      undefined
    emit({
      type: 'usage',
      usage: {
        contextTokens: input(last) + n(last.output_tokens),
        contextWindow,
        inputTokens: this.totals.input,
        outputTokens: this.totals.output,
        // Reported for the whole process, i.e. this conversation.
        costUsd: typeof msg.total_cost_usd === 'number' ? msg.total_cost_usd : undefined
      }
    })
  }

  private onExit(proc: ChildProcessWithoutNullStreams, reason: string): void {
    if (this.proc !== proc) return
    this.proc = null
    this.dropControls()
    this.turns.forget() // the conversation is gone; resend page context next time
    const pending = this.pending
    this.pending = null
    if (pending?.stopped) pending.resolve({ stopped: true })
    else pending?.reject(new Error(reason))
  }

  /** Control requests to a process that is gone get no answer. */
  private dropControls(): void {
    for (const [, waiting] of this.controls) {
      clearTimeout(waiting.timer)
      waiting.resolve(undefined)
    }
    this.controls.clear()
  }

  private kill(): void {
    const proc = this.proc
    this.proc = null
    this.dropControls()
    if (this.pending) {
      this.pending.reject(new Error(t('ai.conversationReset')))
      this.pending = null
    }
    if (proc) {
      proc.removeAllListeners('exit')
      proc.stdin.end()
      proc.kill()
    }
  }
}

/** The setting as a CLI argument ('' = no `--model`); a value that isn't a model name never reaches the CLI. */
function checkedModel(model: string | undefined): string {
  if (!model) return ''
  if (!isValidModel(model)) throw new Error(t('model.invalid'))
  return model
}

/** Claude's plan windows by id, in minutes (the panel names them in the UI language). */
const CLAUDE_LIMIT_MINUTES: Record<string, number> = { five_hour: 300, seven_day: 10080 }

/** `rate_limit_event.rate_limit_info.unifiedWindows` → limits (utilization is 0..1). */
function claudeLimits(info: any): AiUsageLimit[] {
  const windows = info?.unifiedWindows
  if (!windows || typeof windows !== 'object') return []
  const limits: AiUsageLimit[] = []
  for (const [id, w] of Object.entries<any>(windows)) {
    if (typeof w?.utilization !== 'number') continue
    limits.push({
      id,
      label: id.replace(/_/g, ' '),
      windowMinutes: CLAUDE_LIMIT_MINUTES[id],
      usedPercent: Math.round(w.utilization * 100),
      resetsAt: typeof w.resetsAt === 'number' ? w.resetsAt : undefined
    })
  }
  return limits
}
