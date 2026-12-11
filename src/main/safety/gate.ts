import { randomBytes } from 'node:crypto'
import { basename } from 'node:path'
import type { WebContents } from 'electron'
import { IPC, type AiAgentId, type ConfirmAnswer, type ConfirmRequest } from '@shared/types'
import { kindLabel, type Risk } from './inspect'
import { resolveText, text, type LocalText } from '@shared/i18n'
import { getLanguage } from '../i18n'

/** Risks are described to the agent in Korean whatever the UI language (unchanged agent instructions). */
const forAgent = (value: LocalText): string => resolveText('ko', value)
import { siteOf, sitesInText } from './sites'
import type { ToolReview, ToolReviewOptions } from '../ai/provider'

/**
 * Agent safety: hard-to-undo actions wait for the user.
 *
 * Two checkpoints feed one confirmation flow (the card in the AI panel):
 *  1. The CDP bridge (cdpGuard.ts) looks at every input an agent sends to a tab — which element is
 *     under the click, what is focused when it types or presses Enter, which files go into an
 *     upload — and refuses risky ones it has no approval for, asking the user at once.
 *     Playwright retries a refused input until its action timeout, so the user's approval often
 *     lands while the tool call is still running and the retry goes through. When the call has
 *     already failed by then, the MCP filter in front of the agent's Playwright server runs the
 *     same tool call again; on a refusal it replaces the result with the user's answer.
 *  2. The agents' own tool approvals — Claude's `can_use_tool`, Codex's MCP elicitations — go to
 *     `reviewTool`, which asks for tool calls whose risk shows in the arguments (page scripts).
 *
 * The decision never rests on what the agent says it is doing.
 */

/** How long an approval covers retries of the same action, at most. */
const PERMIT_TTL_MS = 3 * 60 * 1000

interface Waiting {
  request: ConfirmRequest
  resolve: (answer: ConfirmAnswer) => void
}

/** The tool call an agent is running (as its MCP filter reported it). */
interface Call {
  id: string
  tool: string
  args?: unknown
  /** Questions asked during this call, by risk key. */
  asks: Map<string, Promise<{ risk: Risk; answer: ConfirmAnswer }>>
  /** An approved risky input went through during this call. */
  used: boolean
}

/** Messages between the MCP filter (one per agent) and the gate, as JSON over a WebSocket. */
export type FilterMessage =
  | { t: 'start'; call: string; tool: string; args?: unknown }
  | { t: 'result'; call: string; isError: boolean }
  | { t: 'end'; call: string }

/**
 * To `start`: run (send the call to the server) or deny (answer it with `message` without running).
 * To `result`: pass (hand the result to the agent), retry (run the call again) or deny.
 */
export type GateReply = { t: 'decision'; call: string; action: 'run' | 'pass' | 'retry' | 'deny'; message?: string }

/** How long a refusal waits for its tool call to reach the MCP filter. */
const REFUSAL_TTL_MS = 60 * 1000

export class SafetyGate {
  private readonly waiting = new Map<string, Waiting>()
  /** Approved action keys per agent (`<tabId>|<risk key>` → expiry). */
  private readonly permits = new Map<AiAgentId, Map<string, number>>()
  private readonly calls = new Map<AiAgentId, Call>()
  /** Agents whose MCP filter is connected to the gate. */
  private readonly filters = new Map<AiAgentId, number>()
  /** Tool calls the user refused before they ran, for the filter to answer (`<tool>|<args>`). */
  private readonly refusals = new Map<AiAgentId, { key: string; message: string; until: number }[]>()
  /**
   * Where an agent may go without asking: the sites of the tabs open when the user asked, sites
   * named in the question (both refreshed on every question) and sites the user approved during
   * this conversation (kept until 새 대화).
   */
  private readonly scope = new Map<AiAgentId, Set<string>>()
  private readonly approvedSites = new Map<AiAgentId, Set<string>>()
  /** Sites already reported to the panel during the current answer. */
  private readonly reported = new Map<AiAgentId, Set<string>>()

  constructor(
    private readonly ui: () => WebContents | null,
    /** Origin of the tab the user is on, for questions that come before any page command. */
    private readonly pageOrigin?: () => string
  ) {}

  // ---- checkpoint 1: CDP input ----

  /**
   * Whether `agent` may go ahead with `risk` on a tab. If not, asks the user (once per action and
   * tool call) and returns the refusal text for the CDP error.
   */
  check(agent: AiAgentId, tabId: number, risk: Risk): string | null {
    const key = `${tabId}|${risk.key}`
    const call = this.calls.get(agent)
    const until = this.permits.get(agent)?.get(key)
    if (until && until > Date.now()) {
      if (call) call.used = true
      return null
    }
    if (call && !call.asks.has(key)) {
      const asked = this.ask(agent, risk).then((answer) => {
        // An approved site stays approved for the conversation.
        if (answer.allow && risk.site) {
          let sites = this.approvedSites.get(agent)
          if (!sites) this.approvedSites.set(agent, (sites = new Set()))
          sites.add(risk.site)
        }
        if (answer.allow) {
          let permits = this.permits.get(agent)
          if (!permits) this.permits.set(agent, (permits = new Map()))
          permits.set(key, Date.now() + PERMIT_TTL_MS)
        }
        return { risk, answer }
      })
      call.asks.set(key, asked)
    }
    return (
      `PPB stopped this action until the user confirms it: ${kindLabel(risk.kind)} — ${forAgent(risk.title)}.` +
      (call ? '' : ' (No confirmation could be shown for this client.)')
    )
  }

  /** A message from an agent's MCP filter. */
  async fromFilter(agent: AiAgentId, msg: FilterMessage): Promise<GateReply | null> {
    if (msg.t === 'start') {
      const refused = this.takeRefusal(agent, msg.tool, msg.args)
      if (refused !== null) return { t: 'decision', call: msg.call, action: 'deny', message: refused }
      this.calls.set(agent, { id: msg.call, tool: msg.tool, args: msg.args, asks: new Map(), used: false })
      return { t: 'decision', call: msg.call, action: 'run' }
    }
    const call = this.calls.get(agent)
    if (msg.t === 'end') {
      if (call?.id === msg.call) this.calls.delete(agent)
      // An approval is for the tool call it was given in (and its retries), not for later calls.
      this.permits.delete(agent)
      return null
    }
    if (!call || call.id !== msg.call || call.asks.size === 0) return { t: 'decision', call: msg.call, action: 'pass' }
    const results = await Promise.all(call.asks.values())
    const denied = results.find((r) => !r.answer.allow)
    if (denied) return { t: 'decision', call: msg.call, action: 'deny', message: deniedMessage(forAgent(denied.risk.title), denied.answer) }
    // Approved. If the call failed before the approved input got through, run it again; if it went
    // through and the call still failed, running it again could repeat the action, so don't.
    if (msg.isError && !call.used) {
      call.asks.clear()
      return { t: 'decision', call: msg.call, action: 'retry' }
    }
    if (msg.isError && call.used) {
      return {
        t: 'decision',
        call: msg.call,
        action: 'pass',
        message:
          '[PPB] The user approved the stopped action and it was then performed. The error below may come from ' +
          'before the approval. Check the page before doing anything again; do not repeat the action.'
      }
    }
    return { t: 'decision', call: msg.call, action: 'pass' }
  }

  // ---- navigation scope ----

  /** A new question: the open tabs and the question decide where the agent may go freely. */
  setScope(agent: AiAgentId, tabUrls: string[], question: string): void {
    const sites = new Set<string>()
    for (const url of tabUrls) {
      const site = siteOf(url)
      if (site) sites.add(site)
    }
    for (const site of sitesInText(question)) sites.add(site)
    this.scope.set(agent, sites)
    this.reported.set(agent, new Set())
  }

  /** 새 대화: approvals of sites end with the conversation. */
  forgetSites(): void {
    this.approvedSites.clear()
  }

  private inScope(agent: AiAgentId, site: string): boolean {
    return !!this.scope.get(agent)?.has(site) || !!this.approvedSites.get(agent)?.has(site)
  }

  /**
   * Going to `url` (navigate, a link, a form) from a page of `origin`: null when it stays within
   * the scope, else a `navigate` risk. Data in the URL toward a new site is called out.
   */
  navigation(agent: AiAgentId, origin: string, url: string, how: LocalText): Risk | null {
    const site = siteOf(url)
    if (!site || this.inScope(agent, site)) return null
    let target = url
    let data = false
    try {
      const u = new URL(url)
      target = u.origin
      data = !!u.search || u.hash.length > 1
    } catch {
      // keep the raw text
    }
    return {
      kind: 'navigate',
      title: text('risk.navigateTitle', { site, how }),
      reason: text(data ? 'risk.navigateDataReason' : 'risk.navigateReason'),
      origin,
      target,
      details: [url.length > 500 ? url.slice(0, 500) + '…' : url],
      key: `navigate|${site}`,
      site
    }
  }

  /** The agent's tab landed on `url`: shown in the panel once per site and answer. */
  visited(agent: AiAgentId, url: string): void {
    const site = siteOf(url)
    const reported = this.reported.get(agent)
    if (!site || !reported || reported.has(site)) return
    reported.add(site)
    const ui = this.ui()
    let origin = url
    try {
      origin = new URL(url).origin
    } catch {
      // keep the URL
    }
    if (ui && !ui.isDestroyed()) ui.send(IPC.aiEvent, { type: 'site', origin, url, known: this.inScope(agent, site) })
  }

  // ---- checkpoint 2: the agents' own tool approvals ----

  /** Decides a tool call before it runs (Claude `can_use_tool`, Codex MCP approval). */
  /** An agent's MCP filter connected to (or left) the gate. */
  filterConnected(agent: AiAgentId, connected: boolean): void {
    const n = (this.filters.get(agent) ?? 0) + (connected ? 1 : -1)
    if (n > 0) this.filters.set(agent, n)
    else {
      this.filters.delete(agent)
      this.refusals.delete(agent)
    }
  }

  private refusalKey(tool: string, input: unknown): string {
    return `${tool.replace(/^mcp__browser__/, '')}|${JSON.stringify(input ?? {})}`
  }

  private takeRefusal(agent: AiAgentId, tool: string, input: unknown): string | null {
    const list = this.refusals.get(agent)
    if (!list) return null
    const now = Date.now()
    const live = list.filter((r) => r.until > now)
    const key = this.refusalKey(tool, input)
    const i = live.findIndex((r) => r.key === key)
    const message = i >= 0 ? live.splice(i, 1)[0].message : null
    if (live.length) this.refusals.set(agent, live)
    else this.refusals.delete(agent)
    return message
  }

  /**
   * PPB's rules for a tool call, before it runs. With `refuseInTool` (Codex, whose approval
   * protocol can only say "declined"), a refusal is left to the MCP filter when it is connected:
   * the call goes ahead and the filter answers it with the refusal and the user's reason.
   */
  async reviewTool(agent: AiAgentId, tool: string, input: unknown, options?: ToolReviewOptions): Promise<ToolReview> {
    const answer = await this.reviewToolRules(agent, tool, input)
    if (answer.allow || !options?.refuseInTool || !this.filters.has(agent)) return answer
    const list = this.refusals.get(agent) ?? []
    list.push({
      key: this.refusalKey(tool, input),
      message: answer.reason ?? 'The user declined this action in PPB.',
      until: Date.now() + REFUSAL_TTL_MS
    })
    this.refusals.set(agent, list)
    return { ...answer, refusedInTool: true }
  }

  private async reviewToolRules(agent: AiAgentId, tool: string, input: unknown): Promise<ConfirmAnswer> {
    const name = tool.replace(/^mcp__browser__/, '')
    const args = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
    if (!name.startsWith('browser_') || name === 'browser_run_code_unsafe') {
      return { allow: false, reason: `${tool} 도구는 PPB에서 쓸 수 없습니다.` } // i18n-ignore: told to the agent
    }
    if (name === 'browser_evaluate') {
      const code = typeof args.function === 'string' ? args.function : ''
      const answer = await this.ask(agent, {
        kind: 'script',
        title:
          typeof args.element === 'string' ? text('risk.scriptTitleElement', { element: args.element }) : text('risk.scriptTitle'),
        reason: text('risk.scriptReason'),
        origin: '',
        details: code ? [code.length > 1500 ? code.slice(0, 1500) + '\n…' : code] : undefined,
        key: `script|${code}`
      }, name)
      return answer.allow ? answer : { allow: false, reason: deniedMessage('스크립트 실행', answer) } // i18n-ignore: told to the agent
    }
    // Files from this computer: over a CDP connection Playwright hands their contents to the page
    // itself (not DOM.setFileInputFiles), so the paths are checked here, before anything is read.
    const paths = Array.isArray(args.paths) ? args.paths.filter((p): p is string => typeof p === 'string') : []
    if ((name === 'browser_file_upload' || name === 'browser_drop') && paths.length) {
      const answer = await this.ask(agent, {
        kind: 'upload',
        title: text(name === 'browser_drop' ? 'risk.localDropTitle' : 'risk.localUploadTitle', { count: paths.length }),
        reason: text('risk.localUploadReason'),
        origin: this.pageOrigin?.() ?? '',
        details: paths.map((p) => `${basename(p)}  (${p})`),
        key: `upload|${paths.join('|')}`
      }, name)
      return answer.allow ? answer : { allow: false, reason: deniedMessage('파일 업로드', answer) } // i18n-ignore: told to the agent
    }
    return { allow: true }
  }

  // ---- the confirmation itself ----

  private ask(agent: AiAgentId, risk: Risk, tool?: string): Promise<ConfirmAnswer> {
    const ui = this.ui()
    if (!ui || ui.isDestroyed()) return Promise.resolve({ allow: false, reason: 'PPB 창이 없어 사용자에게 물을 수 없습니다.' }) // i18n-ignore: told to the agent
    const request: ConfirmRequest = {
      id: randomBytes(8).toString('hex'),
      agent,
      kind: risk.kind,
      // The card is in the UI language; the agent still gets the Korean text (forAgent).
      title: resolveText(getLanguage(), risk.title),
      origin: risk.origin,
      target: risk.target,
      details: risk.details,
      tool: tool ?? this.calls.get(agent)?.tool,
      reason: resolveText(getLanguage(), risk.reason)
    }
    return new Promise((resolve) => {
      this.waiting.set(request.id, { request, resolve })
      ui.send(IPC.aiConfirm, request)
    })
  }

  /** The user's answer from the panel. */
  answer(id: string, answer: ConfirmAnswer): void {
    const waiting = this.waiting.get(id)
    if (!waiting) return
    this.waiting.delete(id)
    waiting.resolve(answer)
  }

  /** Refuses every open question (of one agent, or all): stop, take over, new chat. */
  cancel(reason: string, agent?: AiAgentId): void {
    for (const [id, w] of this.waiting) {
      if (agent && w.request.agent !== agent) continue
      this.waiting.delete(id)
      w.resolve({ allow: false, reason })
      const ui = this.ui()
      if (ui && !ui.isDestroyed()) ui.send(IPC.aiConfirmDone, id)
    }
  }

  /** The agent's answer ended: approvals don't carry over to the next question. */
  endTurn(agent: AiAgentId): void {
    this.cancel('답변이 끝났습니다.', agent) // i18n-ignore: told to the agent
    this.permits.delete(agent)
    this.calls.delete(agent)
  }
}

/** What the agent is told when the user says no. */
function deniedMessage(what: string, answer: ConfirmAnswer): string {
  const reason = !answer.allow && answer.reason?.trim() ? answer.reason.trim() : ''
  return (
    `The user declined this action in PPB (${what}).` +
    (reason ? ` Reason from the user: ${reason}` : ' No reason given.') +
    ' Do not retry it or reach the same result another way in this answer; tell the user what you were going to do' +
    ' (and their reason, if any) and continue only as they direct. If the user asks for it again in a later message,' +
    ' try again: PPB will ask them again.'
  )
}
