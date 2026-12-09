import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { app } from 'electron'
import type { AiMode, AiProvider, AskRequest } from './provider'
import type { CliAgentOptions } from './claudeCli'
import { cliEnv, findCli } from './findCli'
import { systemPrompt, toolStep, TurnBuilder } from './prompts'
import type { McpStdioServer } from '../automation/playwrightMcp'

const BUSY = '이전 질문에 대한 답변이 아직 진행 중입니다.'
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
  resolve: (text: string) => void
  reject: (err: Error) => void
  onDelta: (text: string) => void
  /** Everything streamed so far, including agent tool steps. */
  transcript: string
  /** Last non-retryable error the server reported for this turn. */
  error?: string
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
    `${prefix}.tool_timeout_sec=${toml(120)}`,
    // With approvalPolicy "never", tools that would need approval are rejected outright;
    // the browser tools are the point of agent mode, so pre-approve this server (only).
    `${prefix}.default_tools_approval_mode=${toml('approve')}`
  ]
}

/**
 * Talks to the user's own Codex CLI through `codex app-server` (JSON-RPC over stdio, the same
 * interface Codex's IDE integrations use), so it runs on the user's ChatGPT/OpenAI login.
 * One app-server process per mode; one ephemeral thread per conversation.
 */
export class CodexCliProvider implements AiProvider {
  private proc: ChildProcessWithoutNullStreams | null = null
  private procMode: AiMode = 'chat'
  private starting: Promise<string> | null = null
  private threadId: string | null = null
  private nextId = 1
  private readonly requests = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>()
  private pending: Pending | null = null
  private readonly turns = new TurnBuilder()
  private stderrTail = ''

  constructor(private readonly options: CliAgentOptions) {}

  async ask({ question, mode, page, onDelta }: AskRequest): Promise<string> {
    if (this.pending) throw new Error(BUSY)
    if (this.proc && this.procMode !== mode) this.reset()
    const threadId = await this.ensureThread(mode)
    if (this.pending) throw new Error(BUSY)
    const text = this.turns.build(question, mode, page)
    return new Promise<string>((resolve, reject) => {
      this.pending = { threadId, resolve, reject, onDelta, transcript: '' }
      this.request('turn/start', { threadId, input: [{ type: 'text', text }] }).catch((err: Error) => {
        if (this.pending?.threadId !== threadId) return
        this.pending = null
        reject(err)
      })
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

  private ensureThread(mode: AiMode): Promise<string> {
    if (this.threadId) return Promise.resolve(this.threadId)
    this.starting ??= this.start(mode)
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

  private async start(mode: AiMode): Promise<string> {
    const bin = findCli('codex', this.options.path)
    if (!bin) {
      throw new Error(
        'Codex CLI를 찾을 수 없습니다. `npm i -g @openai/codex`(또는 `brew install codex`)로 설치하고 터미널에서 `codex login`으로 로그인한 뒤 다시 시도하세요. ' +
          '설치 위치가 특별하다면 PPB_CODEX_PATH 환경변수나 설정 파일의 ai.codex.path로 지정할 수 있습니다.'
      )
    }
    const config = baseConfig()
    // The only extra tools: Playwright MCP attached to PPB's own tabs (unsafe tools filtered out).
    if (mode === 'agent') config.push(...mcpConfig(await this.options.browserMcp()))
    const args = [...config.flatMap((c) => ['-c', c]), 'app-server']

    mkdirSync(this.options.workDir, { recursive: true })
    const proc = spawn(bin, args, { cwd: this.options.workDir, env: cliEnv(bin), stdio: ['pipe', 'pipe', 'pipe'] })
    this.proc = proc
    this.procMode = mode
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
      // No approval UI in PPB: never ask; the read-only sandbox (and disabled shell) bounds the rest.
      approvalPolicy: 'never',
      sandbox: 'read-only',
      // Like Claude's --no-session-persistence: browsing chats stay out of ~/.codex history.
      ephemeral: true,
      developerInstructions: systemPrompt(mode),
      ...(this.options.model ? { model: this.options.model } : {})
    })
    const threadId = result?.thread?.id
    if (typeof threadId !== 'string') throw new Error('Codex app-server가 대화(thread)를 시작하지 못했습니다.')
    if (this.proc !== proc) throw new Error('대화가 초기화되었습니다.')
    this.threadId = threadId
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

  /** The server asks the client to approve something. PPB has no approval UI, so decide here. */
  private answerServerRequest({ id, method, params }: RpcMessage): void {
    const respond = (result: unknown): void => this.send({ id, result })
    switch (method) {
      case 'mcpServer/elicitation/request': {
        // Tool-call confirmations: allow PPB's own browser server in agent mode, nothing else.
        const server = params?.serverName ?? params?.server_name ?? params?.server
        const ok = this.procMode === 'agent' && (server === undefined || server === 'browser')
        respond(ok ? { action: 'accept', content: null, _meta: null } : { action: 'decline', content: null, _meta: null })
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
    const emit = (text: string): void => {
      pending.transcript += text
      pending.onDelta(text)
    }

    switch (method) {
      case 'item/agentMessage/delta':
        if (typeof params.delta === 'string') emit(params.delta)
        return
      case 'item/started': {
        const item = params.item ?? {}
        if (item.type === 'mcpToolCall') emit(toolStep(pending.transcript, String(item.tool ?? 'tool')))
        else if (item.type === 'agentMessage' && pending.transcript && !pending.transcript.endsWith('\n')) emit('\n')
        return
      }
      case 'error':
        if (!params.willRetry) pending.error = params.error?.message ?? params.message
        return
      case 'turn/completed': {
        const turn = params.turn ?? {}
        this.pending = null
        if (turn.status === 'completed') {
          pending.resolve(pending.transcript.trim())
        } else {
          const reason = turn.error?.message ?? pending.error ?? `Codex 응답이 중단되었습니다 (${turn.status ?? 'unknown'})`
          pending.reject(new Error(reason))
        }
        return
      }
    }
  }
}
