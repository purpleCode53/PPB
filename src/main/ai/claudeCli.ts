import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { BUSY, toolName, toolOutput, type AiEvent, type AiProvider, type AskRequest, type AskResult, type BrowserMcpFactory } from './provider'
import { cliEnv, findCli } from './findCli'
import { SYSTEM_PROMPT, TurnBuilder } from './prompts'
import { BLOCKED_PLAYWRIGHT_TOOLS } from '../automation/playwrightMcp'

export interface CliAgentOptions {
  /** Absolute path to the executable; auto-detected when unset. */
  path?: string
  model?: string
  /** Working directory for the CLI process; kept outside the project so nothing is written into the repo. */
  workDir: string
  /** The MCP server that lets the agent operate the browser's tabs. */
  browserMcp: BrowserMcpFactory
}

interface Pending {
  resolve: (result: AskResult) => void
  reject: (err: Error) => void
  onEvent: (event: AiEvent) => void
  stopped: boolean
}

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

  constructor(private readonly options: CliAgentOptions) {}

  async ask({ question, page, onEvent }: AskRequest): Promise<AskResult> {
    if (this.pending) throw new Error(BUSY)
    const proc = await this.ensureProcess()
    if (this.pending) throw new Error(BUSY)
    const content = this.turns.build(question, page)
    return new Promise<AskResult>((resolve, reject) => {
      this.pending = { resolve, reject, onEvent, stopped: false }
      proc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n')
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
        'Claude Code CLI를 찾을 수 없습니다. https://claude.com/claude-code 에서 설치하고 `claude`로 로그인한 뒤 다시 시도하세요. ' +
          '설치 위치가 특별하다면 PPB_CLAUDE_PATH 환경변수나 설정 파일의 ai.claude.path로 지정할 수 있습니다.'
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
      '--allowedTools', 'mcp__browser',
      // Already hidden by mcp-filter; denied here too as a second layer.
      '--disallowedTools', ...BLOCKED_PLAYWRIGHT_TOOLS.map((t) => `mcp__browser__${t}`)
    ]
    if (this.options.model) args.push('--model', this.options.model)

    mkdirSync(this.options.workDir, { recursive: true })
    const proc = spawn(bin, args, { cwd: this.options.workDir, env: cliEnv(bin), stdio: ['pipe', 'pipe', 'pipe'] })
    this.proc = proc
    this.stderrTail = ''

    createInterface({ input: proc.stdout }).on('line', (line) => this.handleLine(line))
    proc.stderr.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString()).slice(-2000)
    })
    proc.on('error', (err) => this.onExit(proc, `Claude CLI 실행 실패: ${err.message}`))
    proc.on('exit', (code, signal) => {
      const detail = this.stderrTail.trim()
      this.onExit(proc, `Claude CLI가 종료되었습니다 (code ${code ?? signal})${detail ? `: ${detail}` : ''}`)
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
    }
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    const pending = this.pending
    if (!pending) return
    const emit = pending.onEvent

    if (msg.type === 'stream_event') {
      const delta = msg.event?.type === 'content_block_delta' ? msg.event.delta : null
      if (delta?.type === 'text_delta') emit({ type: 'text', text: String(delta.text ?? '') })
      else if (delta?.type === 'thinking_delta') emit({ type: 'thinking', text: String(delta.thinking ?? '') })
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
      this.pending = null
      if (pending.stopped) pending.resolve({ stopped: true })
      else if (msg.is_error || msg.subtype !== 'success') {
        pending.reject(new Error(msg.result || msg.errors?.join('\n') || `Claude CLI 오류 (${msg.subtype})`))
      } else pending.resolve({ stopped: false })
    }
  }

  private onExit(proc: ChildProcessWithoutNullStreams, reason: string): void {
    if (this.proc !== proc) return
    this.proc = null
    this.turns.forget() // the conversation is gone; resend page context next time
    const pending = this.pending
    this.pending = null
    if (pending?.stopped) pending.resolve({ stopped: true })
    else pending?.reject(new Error(reason))
  }

  private kill(): void {
    const proc = this.proc
    this.proc = null
    if (this.pending) {
      this.pending.reject(new Error('대화가 초기화되었습니다.'))
      this.pending = null
    }
    if (proc) {
      proc.removeAllListeners('exit')
      proc.stdin.end()
      proc.kill()
    }
  }
}
