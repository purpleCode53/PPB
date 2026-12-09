import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { createInterface } from 'node:readline'
import type { AiMode, AiProvider, AskRequest, BrowserMcpFactory } from './provider'
import { cliEnv, findCli } from './findCli'
import { systemPrompt, toolStep, TurnBuilder } from './prompts'
import { BLOCKED_PLAYWRIGHT_TOOLS } from '../automation/playwrightMcp'

export interface CliAgentOptions {
  /** Absolute path to the executable; auto-detected when unset. */
  path?: string
  model?: string
  /** Working directory for the CLI process; kept outside the project so nothing is written into the repo. */
  workDir: string
  /** The MCP server that lets the agent drive the browser's tabs (agent mode). */
  browserMcp: BrowserMcpFactory
}

interface Pending {
  resolve: (text: string) => void
  reject: (err: Error) => void
  onDelta: (text: string) => void
  /** Everything streamed so far, including agent tool steps. */
  transcript: string
}

const BUSY = '이전 질문에 대한 답변이 아직 진행 중입니다.'

/**
 * Talks to the user's own Claude Code CLI (`claude -p` in stream-json mode), so it runs on the
 * user's Claude login. One long-lived process per conversation; restarts on demand.
 */
export class ClaudeCliProvider implements AiProvider {
  private proc: ChildProcessWithoutNullStreams | null = null
  private procMode: AiMode = 'chat'
  private pending: Pending | null = null
  private readonly turns = new TurnBuilder()
  private stderrTail = ''

  constructor(private readonly options: CliAgentOptions) {}

  async ask({ question, mode, page, onDelta }: AskRequest): Promise<string> {
    if (this.pending) throw new Error(BUSY)
    // Each mode is its own conversation with its own tools; switching starts a fresh process.
    if (this.proc && this.procMode !== mode) this.reset()
    const proc = await this.ensureProcess(mode)
    if (this.pending) throw new Error(BUSY)
    const content = this.turns.build(question, mode, page)
    return new Promise<string>((resolve, reject) => {
      this.pending = { resolve, reject, onDelta, transcript: '' }
      proc.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n')
    })
  }

  reset(): void {
    this.kill()
    this.turns.forget()
  }

  dispose(): void {
    this.kill()
  }

  private async ensureProcess(mode: AiMode): Promise<ChildProcessWithoutNullStreams> {
    if (this.proc) return this.proc
    const bin = findCli('claude', this.options.path)
    if (!bin) {
      throw new Error(
        'Claude Code CLI를 찾을 수 없습니다. https://claude.com/claude-code 에서 설치하고 `claude`로 로그인한 뒤 다시 시도하세요. ' +
          '설치 위치가 특별하다면 PPB_CLAUDE_PATH 환경변수나 설정 파일의 ai.claude.path로 지정할 수 있습니다.'
      )
    }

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
      '--system-prompt', systemPrompt(mode)
    ]
    if (mode === 'agent') {
      // The only tools: Playwright MCP attached to PPB's own tabs.
      const server = await this.options.browserMcp()
      if (this.proc) return this.proc // another ask raced us while the bridge started
      args.push(
        '--mcp-config', JSON.stringify({ mcpServers: { browser: server } }),
        '--allowedTools', 'mcp__browser',
        // Already hidden by mcp-filter; denied here too as a second layer.
        '--disallowedTools', ...BLOCKED_PLAYWRIGHT_TOOLS.map((t) => `mcp__browser__${t}`)
      )
    }
    if (this.options.model) args.push('--model', this.options.model)

    mkdirSync(this.options.workDir, { recursive: true })
    const proc = spawn(bin, args, { cwd: this.options.workDir, env: cliEnv(bin), stdio: ['pipe', 'pipe', 'pipe'] })
    this.proc = proc
    this.procMode = mode
    this.stderrTail = ''

    createInterface({ input: proc.stdout }).on('line', (line) => this.handleLine(line))
    proc.stderr.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString()).slice(-2000)
    })
    proc.on('error', (err) => this.onExit(`Claude CLI 실행 실패: ${err.message}`))
    proc.on('exit', (code, signal) => {
      const detail = this.stderrTail.trim()
      this.onExit(`Claude CLI가 종료되었습니다 (code ${code ?? signal})${detail ? `: ${detail}` : ''}`)
    })
    return proc
  }

  private handleLine(line: string): void {
    let msg: { type?: string; subtype?: string; event?: any; is_error?: boolean; result?: string; errors?: string[] }
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    const pending = this.pending
    if (!pending) return

    const emit = (text: string): void => {
      pending.transcript += text
      pending.onDelta(text)
    }
    if (msg.type === 'stream_event') {
      const ev = msg.event
      if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta') emit(ev.delta.text)
      else if (ev?.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
        emit(toolStep(pending.transcript, String(ev.content_block.name ?? '')))
      } else if (ev?.type === 'message_start' && pending.transcript && !pending.transcript.endsWith('\n')) {
        emit('\n')
      }
    } else if (msg.type === 'result') {
      this.pending = null
      if (msg.is_error || msg.subtype !== 'success') {
        pending.reject(new Error(msg.result || msg.errors?.join('\n') || `Claude CLI 오류 (${msg.subtype})`))
      } else {
        // Keep the whole streamed transcript (tool steps included), not just the final message.
        pending.resolve(pending.transcript.trim() || msg.result || '')
      }
    }
  }

  private onExit(reason: string): void {
    this.proc = null
    this.turns.forget() // the conversation is gone; resend page context next time
    const pending = this.pending
    this.pending = null
    pending?.reject(new Error(reason))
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
