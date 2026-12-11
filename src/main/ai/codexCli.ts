import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { spawnCli } from '../cliProcesses'
import { mkdirSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { app } from 'electron'
import { BUSY, toolName, toolOutput, type AiEvent, type AiProvider, type AskRequest, type AskResult } from './provider'
import type { CliAgentOptions } from './claudeCli'
import type { AiUsageLimit } from '@shared/types'
import { MODEL_TEXT, isValidModel } from '@shared/aiModels'
import { cliEnv, findCli } from './findCli'
import { SYSTEM_PROMPT, TurnBuilder } from './prompts'
import type { McpStdioServer } from '../automation/playwrightMcp'

const REQUEST_TIMEOUT_MS = 60_000

interface RpcMessage {
  id?: number | string
  method?: string
  params?: any
  result?: any
  error?: { code?: number; message?: string }
}

interface Pending {
  threadId: string
  /** Known once turn/start answers; needed to interrupt the turn. */
  turnId?: string
  resolve: (result: AskResult) => void
  reject: (err: Error) => void
  onEvent: (event: AiEvent) => void
  stopped: boolean
  /** Last non-retryable error the server reported for this turn. */
  error?: string
  /** Set when the CLI refused the model: what the panel shows instead of the raw error. */
  modelError?: string
  /** The model this turn runs on ('' = CLI default), for a readable error when the account can't use it. */
  model: string
}

/** Encodes a value as a TOML literal for `codex -c key=value`. */
function toml(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value) // JSON string escapes are valid TOML basic strings
  if (Array.isArray(value)) return `[${value.map(toml).join(', ')}]`
  if (value && typeof value === 'object') {
    return `{ ${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)} = ${toml(v)}`).join(', ')} }`
  }
  return String(value)
}

/**
 * Config overrides for every PPB conversation: Codex is used as a chat/browser agent here, not as
 * a coding agent, so its shell and web search are turned off. (Sandbox and approvals are set
 * per thread as well; see thread/start.)
 */
function baseConfig(): string[] {
  return [
    `features.shell_tool=${toml(false)}`,
    `features.apps=${toml(false)}`,
    `web_search=${toml('disabled')}`
  ]
}

function mcpConfig(server: McpStdioServer): string[] {
  const prefix = 'mcp_servers.browser'
  return [
    `${prefix}.command=${toml(server.command)}`,
    `${prefix}.args=${toml(server.args)}`,
    `${prefix}.env=${toml(server.env)}`,
    `${prefix}.startup_timeout_sec=${toml(60)}`,
    // A tool call can wait for the user's confirmation (src/main/safety), so allow it time.
    `${prefix}.tool_timeout_sec=${toml(1800)}`,
    // Every browser tool call comes to PPB as an approval request (mcpServer/elicitation/request)
    // and is decided by the same rules as Claude's (risky ones ask the user).
    `${prefix}.default_tools_approval_mode=${toml('prompt')}`
  ]
}

/**
 * Talks to the user's own Codex CLI through `codex app-server` (JSON-RPC over stdio, the same
 * interface Codex's IDE integrations use), so it runs on the user's ChatGPT/OpenAI login.
 * One app-server process and one ephemeral thread per conversation.
 */
export class CodexCliProvider implements AiProvider {
  private proc: ChildProcessWithoutNullStreams | null = null
  private starting: Promise<string> | null = null
  private threadId: string | null = null
  private nextId = 1
  private readonly requests = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()
  private pending: Pending | null = null
  private readonly turns = new TurnBuilder()
  private stderrTail = ''
  /** The model the thread runs on as PPB set it ('' = CLI default); compared with the setting each message. */
  private appliedModel = ''
  /** The CLI's default model, known when the thread started without one; lets 기본값 come back in place. */
  private defaultModel: string | null = null

  constructor(private readonly options: CliAgentOptions) {}

  async ask({ question, pages, activeTabId, images, onEvent }: AskRequest): Promise<AskResult> {
    if (this.pending) throw new Error(BUSY)
    const model = checkedModel(this.options.model())
    let threadId = await this.ensureThread()
    if (this.pending) throw new Error(BUSY)
    // A new model applies from this turn on (turn/start `model`), in the same conversation. Back to
    // the default needs the default's name; without it the conversation starts over.
    let turnModel: string | undefined
    if (model !== this.appliedModel) {
      turnModel = model || this.defaultModel || undefined
      if (!turnModel) {
        this.reset()
        onEvent({ type: 'notice', text: MODEL_TEXT.restartedDefault })
        threadId = await this.ensureThread()
        if (this.pending) throw new Error(BUSY)
      }
    }
    const text = this.turns.build(question, pages, activeTabId)
    return new Promise<AskResult>((resolve, reject) => {
      const pending: Pending = { threadId, resolve, reject, onEvent, stopped: false, model }
      this.pending = pending
      // app-server UserInput: images as data URLs (no files on disk), then the text.
      const input = [
        ...(images ?? []).map((img) => ({ type: 'image', url: `data:${img.mediaType};base64,${img.data}` })),
        { type: 'text', text }
      ]
      this.request('turn/start', { threadId, input, ...(turnModel ? { model: turnModel } : {}) }).then(
        (result) => {
          if (this.threadId === threadId) this.appliedModel = model
          pending.turnId = result?.turn?.id
          if (pending.stopped && this.pending === pending) this.interrupt(pending)
        },
        (err: Error) => {
          if (this.pending !== pending) return
          this.pending = null
          reject(err)
        }
      )
    })
  }

  stop(): void {
    const pending = this.pending
    if (!pending || pending.stopped) return
    pending.stopped = true
    // Without a turn id yet, turn/start's answer sends the interrupt.
    if (pending.turnId) this.interrupt(pending)
  }

  /** Adds a note to the running turn (turn/steer), e.g. why a tool call was declined. */
  private steer(threadId: unknown, turnId: unknown, text: string): void {
    if (typeof threadId !== 'string' || typeof turnId !== 'string') return
    this.request('turn/steer', { threadId, expectedTurnId: turnId, input: [{ type: 'text', text }] }).catch((err) => {
      // The turn may be over; nothing to tell.
      console.warn('[codex] turn/steer failed:', err instanceof Error ? err.message : err)
    })
  }

  private interrupt(pending: Pending): void {
    this.request('turn/interrupt', { threadId: pending.threadId, turnId: pending.turnId }).catch(() => {
      // The turn may have just finished; turn/completed settles the ask either way.
    })
  }

  reset(): void {
    this.kill('대화가 초기화되었습니다.')
    this.turns.forget()
  }

  dispose(): void {
    this.kill('대화가 초기화되었습니다.')
  }

  // ---- process / thread lifecycle ----

  private ensureThread(): Promise<string> {
    if (this.threadId) return Promise.resolve(this.threadId)
    this.starting ??= this.start()
      .catch((err: Error) => {
        // Don't leave a half-started app-server behind; the next ask starts clean.
        this.kill(err.message)
        throw err
      })
      .finally(() => {
        this.starting = null
      })
    return this.starting
  }

  private async start(): Promise<string> {
    const bin = findCli('codex', this.options.path)
    if (!bin) {
      throw new Error(
        'Codex CLI를 찾을 수 없습니다. `npm i -g @openai/codex`(또는 `brew install codex`)로 설치하고 터미널에서 `codex login`으로 로그인한 뒤 다시 시도하세요. ' +
          '설치 위치가 특별하다면 PPB_CODEX_PATH 환경변수나 설정 파일의 ai.codex.path로 지정할 수 있습니다.'
      )
    }
    // The only tools: Playwright MCP attached to PPB's own tabs (unsafe tools filtered out).
    const config = [...baseConfig(), ...mcpConfig(await this.options.browserMcp())]
    const model = checkedModel(this.options.model())
    const args = [...config.flatMap((c) => ['-c', c]), 'app-server']

    mkdirSync(this.options.workDir, { recursive: true })
    const proc = spawnCli(bin, args, { cwd: this.options.workDir, env: cliEnv(bin) })
    this.proc = proc
    this.stderrTail = ''

    createInterface({ input: proc.stdout }).on('line', (line) => this.handleLine(line))
    proc.stderr.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString()).slice(-2000)
    })
    proc.on('error', (err) => this.onExit(proc, `Codex CLI 실행 실패: ${err.message}`))
    proc.on('exit', (code, signal) => {
      const detail = this.stderrTail.trim()
      this.onExit(proc, `Codex CLI가 종료되었습니다 (code ${code ?? signal})${detail ? `: ${detail}` : ''}`)
    })

    await this.request('initialize', { clientInfo: { name: 'ppb', title: 'PPB', version: app.getVersion() } })
    this.notify('initialized')
    const result = await this.request('thread/start', {
      cwd: this.options.workDir,
      // Approvals come to PPB (answerServerRequest): browser tools by PPB's safety rules, anything
      // else declined. The read-only sandbox (and disabled shell) bounds the rest.
      approvalPolicy: 'on-request',
      sandbox: 'read-only',
      // Like Claude's --no-session-persistence: browsing chats stay out of ~/.codex history.
      ephemeral: true,
      developerInstructions: SYSTEM_PROMPT,
      ...(model ? { model } : {})
    })
    const threadId = result?.thread?.id
    if (typeof threadId !== 'string') throw new Error('Codex app-server가 대화(thread)를 시작하지 못했습니다.')
    if (this.proc !== proc) throw new Error('대화가 초기화되었습니다.')
    this.threadId = threadId
    this.appliedModel = model
    this.defaultModel = !model && isValidModel(result?.model) ? result.model : null
    return threadId
  }

  private onExit(proc: ChildProcessWithoutNullStreams, reason: string): void {
    if (this.proc !== proc) return
    this.proc = null
    this.threadId = null
    this.turns.forget()
    this.failAll(reason)
  }

  private kill(reason: string): void {
    const proc = this.proc
    this.proc = null
    this.threadId = null
    this.failAll(reason)
    if (proc) {
      proc.stdin.end()
      proc.kill()
    }
  }

  private failAll(reason: string): void {
    for (const [, req] of this.requests) {
      clearTimeout(req.timer)
      req.reject(new Error(reason))
    }
    this.requests.clear()
    const pending = this.pending
    this.pending = null
    pending?.reject(new Error(reason))
  }

  // ---- JSON-RPC ----

  private send(msg: RpcMessage): void {
    this.proc?.stdin.write(JSON.stringify(msg) + '\n')
  }

  private notify(method: string, params?: unknown): void {
    this.send(params === undefined ? { method } : { method, params })
  }

  private request(method: string, params: unknown): Promise<any> {
    if (!this.proc) return Promise.reject(new Error('Codex CLI가 실행 중이 아닙니다.'))
    const id = this.nextId++
    return new Promise((resolve, reject) => {
      // turn/start answers right away (the turn itself streams as notifications), so one timeout fits all.
      const timer = setTimeout(() => {
        this.requests.delete(id)
        reject(new Error(`Codex app-server ${method} 응답 시간 초과`))
      }, REQUEST_TIMEOUT_MS)
      this.requests.set(id, { resolve, reject, timer })
      this.send({ id, method, params })
    })
  }

  private handleLine(line: string): void {
    let msg: RpcMessage
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg.id !== undefined && msg.method === undefined) {
      // Response to one of our requests.
      const req = typeof msg.id === 'number' ? this.requests.get(msg.id) : undefined
      if (!req) return
      this.requests.delete(msg.id as number)
      clearTimeout(req.timer)
      if (msg.error) req.reject(new Error(msg.error.message || `Codex 오류 (${msg.error.code})`))
      else req.resolve(msg.result)
    } else if (msg.id !== undefined && msg.method) {
      this.answerServerRequest(msg)
    } else if (msg.method) {
      this.handleNotification(msg.method, msg.params ?? {})
    }
  }

  /** The server asks the client to approve something: browser tool calls go to PPB's rules. */
  private answerServerRequest({ id, method, params }: RpcMessage): void {
    const proc = this.proc
    const respond = (result: unknown): void => {
      if (this.proc === proc) this.send({ id, result })
    }
    switch (method) {
      case 'mcpServer/elicitation/request': {
        const meta = params?._meta ?? {}
        const decline = { action: 'decline', content: null, _meta: null }
        // Only tool-call approvals of PPB's own browser server; other elicitations are declined.
        if (params?.serverName !== 'browser' || meta.codex_approval_kind !== 'mcp_tool_call') {
          respond(decline)
          return
        }
        const tool = String(meta.tool_name ?? '')
        this.options.reviewTool(tool, meta.tool_params ?? {}, { refuseInTool: true }).then(
          (answer) => {
            // refusedInTool: PPB's MCP filter answers the call with the refusal and the reason.
            if (answer.allow || answer.refusedInTool) return respond({ action: 'accept', content: null, _meta: null })
            respond(decline)
            // A decline reaches the model only as "user rejected"; pass on why.
            this.steer(params.threadId, params.turnId, `[PPB] ${tool} was not run. ${answer.reason ?? 'The user declined it.'}`)
          },
          () => respond(decline)
        )
        return
      }
      case 'item/commandExecution/requestApproval':
      case 'item/fileChange/requestApproval':
        respond({ decision: 'decline' })
        return
      case 'execCommandApproval':
      case 'applyPatchApproval':
        respond({ decision: 'abort' })
        return
      default:
        this.send({ id, error: { code: -32601, message: `PPB does not support ${method}` } })
    }
  }

  private handleNotification(method: string, params: any): void {
    const pending = this.pending
    if (!pending || (params.threadId && params.threadId !== pending.threadId)) return
    const emit = pending.onEvent

    switch (method) {
      case 'item/agentMessage/delta':
        if (typeof params.delta === 'string') emit({ type: 'text', text: params.delta })
        return
      case 'item/reasoning/summaryTextDelta':
        if (typeof params.delta === 'string') emit({ type: 'thinking', text: params.delta })
        return
      case 'item/reasoning/summaryPartAdded':
        emit({ type: 'thinking', text: '\n\n' })
        return
      case 'item/started': {
        const item = params.item ?? {}
        if (item.type === 'mcpToolCall') {
          emit({ type: 'tool-start', id: String(item.id), name: toolName(String(item.tool ?? 'tool')), input: item.arguments })
        }
        return
      }
      case 'item/completed': {
        const item = params.item ?? {}
        // Separate consecutive messages of one turn into paragraphs.
        if (item.type === 'agentMessage') emit({ type: 'text', text: '\n\n' })
        if (item.type !== 'mcpToolCall') return
        const ok = item.status === 'completed' && !item.error && !item.result?.isError
        emit({ type: 'tool-end', id: String(item.id), ok, output: item.error?.message ?? toolOutput(item.result?.content) })
        return
      }
      case 'error': {
        if (params.willRetry) return
        pending.error = params.error?.message ?? params.message
        if (params.error?.codexErrorInfo === 'modelNotFound') {
          pending.modelError = MODEL_TEXT.unavailable(pending.model || MODEL_TEXT.defaultModel, String(pending.error ?? 'model not found'))
        }
        return
      }
      case 'thread/tokenUsage/updated': {
        const usage = params.tokenUsage ?? {}
        const n = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
        emit({
          type: 'usage',
          usage: {
            // `last` is the latest model call, i.e. the conversation as the model sees it now.
            contextTokens: n(usage.last?.totalTokens),
            contextWindow: n(usage.modelContextWindow),
            inputTokens: n(usage.total?.inputTokens),
            outputTokens: n(usage.total?.outputTokens)
          }
        })
        return
      }
      case 'account/rateLimits/updated': {
        const limits = codexLimits(params.rateLimits)
        if (limits.length) emit({ type: 'usage', usage: { limits } })
        return
      }
      case 'turn/completed': {
        const turn = params.turn ?? {}
        this.pending = null
        if (turn.status === 'completed') pending.resolve({ stopped: false })
        else if (pending.stopped || turn.status === 'interrupted') pending.resolve({ stopped: true })
        else {
          const reason = pending.modelError ?? turn.error?.message ?? pending.error ?? `Codex 응답이 중단되었습니다 (${turn.status ?? 'unknown'})`
          pending.reject(new Error(reason))
        }
        return
      }
    }
  }
}

/** The setting as the thread's model ('' = CLI default); a value that isn't a model name never reaches the CLI. */
function checkedModel(model: string | undefined): string {
  if (!model) return ''
  if (!isValidModel(model)) throw new Error(MODEL_TEXT.invalid)
  return model
}

/** A window length as the status bar shows it: 300 min → `5시간`, 10080 min → `주간`. */
function windowLabel(minutes: number): string {
  if (minutes === 10080) return '주간'
  if (minutes % 1440 === 0) return `${minutes / 1440}일`
  if (minutes % 60 === 0) return `${minutes / 60}시간`
  return `${minutes}분`
}

/** `account/rateLimits/updated` → limits (primary is the short window, secondary the weekly one). */
function codexLimits(rateLimits: any): AiUsageLimit[] {
  const limits: AiUsageLimit[] = []
  for (const id of ['primary', 'secondary'] as const) {
    const w = rateLimits?.[id]
    if (typeof w?.usedPercent !== 'number') continue
    limits.push({
      id,
      label: typeof w.windowDurationMins === 'number' ? windowLabel(w.windowDurationMins) : id,
      usedPercent: Math.round(w.usedPercent),
      resetsAt: typeof w.resetsAt === 'number' ? w.resetsAt : undefined
    })
  }
  return limits
}
