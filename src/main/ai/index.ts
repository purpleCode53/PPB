import { app } from 'electron'
import { join } from 'node:path'
import type { AiAgentId, AiAgentInfo, AiAgentsState } from '@shared/types'
import { loadSettings, type CliAgentSettings } from '../settings'
import { ClaudeCliProvider, type CliAgentOptions } from './claudeCli'
import { CodexCliProvider } from './codexCli'
import { findCli } from './findCli'
import { markModelRefused, setAnswering } from './models'
import { type AiProvider, type AskRequest, type AskResult, type BrowserAccess } from './provider'
import type { MessageKey } from '@shared/i18n'
import { t } from '../i18n'

export type { AiAgentId, AiProvider, BrowserAccess } from './provider'

/**
 * CLI agents PPB can drive, one entry each (the same shape as Orca's agent specs): which binary,
 * how to set it up, and the provider that speaks its protocol. A new CLI plugs in here.
 */
interface AgentSpec {
  id: AiAgentId
  label: string
  binary: string
  setupHint: MessageKey
  settings: (s: ReturnType<typeof loadSettings>['ai']) => CliAgentSettings
  create: (options: CliAgentOptions) => AiProvider
}

const AGENTS: AgentSpec[] = [
  {
    id: 'claude',
    label: 'Claude',
    binary: 'claude',
    setupHint: 'ai.setupHintClaude',
    settings: (ai) => ai.claude,
    create: (options) => new ClaudeCliProvider(options)
  },
  {
    id: 'codex',
    label: 'Codex',
    binary: 'codex',
    setupHint: 'ai.setupHintCodex',
    settings: (ai) => ai.codex,
    create: (options) => new CodexCliProvider(options)
  }
]

/** Lists the agents and whether each CLI is installed. */
export function listAgents(): AiAgentsState {
  const { ai } = loadSettings()
  const agents: AiAgentInfo[] = AGENTS.map((spec) => ({
    id: spec.id,
    label: spec.label,
    available: findCli(spec.binary, spec.settings(ai).path) !== null,
    setupHint: t(spec.setupHint),
    // Both CLIs take images: Claude as stream-json image blocks, Codex app-server as image input.
    images: true
  }))
  // Start on an installed agent when the configured default isn't installed.
  const preferred = agents.find((a) => a.id === ai.defaultAgent)
  const defaultAgent = preferred?.available ? preferred.id : (agents.find((a) => a.available)?.id ?? ai.defaultAgent)
  return { agents, defaultAgent }
}

function agentLabel(id: AiAgentId): string {
  return AGENTS.find((a) => a.id === id)?.label ?? id
}

/**
 * Routes each question to the chosen agent's provider. Every agent keeps its own conversation,
 * so switching agents in the panel doesn't lose the other one.
 *
 * The agents share one set of tabs, driven through the CDP bridge by one client at a time, so
 * only one agent answers at a time: while it does, it holds the bridge; afterwards the next
 * agent's browser tools take the bridge over (and the first one reconnects when it is asked again).
 */
class AgentHub implements AiProvider {
  private readonly providers = new Map<AiAgentId, AiProvider>()
  private readonly answering = new Set<AiAgentId>()

  constructor(private readonly browser: BrowserAccess) {}

  async ask(request: AskRequest): Promise<AskResult> {
    const settings = loadSettings().ai
    const id = request.agent ?? settings.defaultAgent
    if (this.answering.has(id)) throw new Error(t('ai.busy'))
    const other = [...this.answering][0]
    if (other) {
      throw new Error(t('ai.otherAgentBusy', { other: agentLabel(other), agent: agentLabel(id) }))
    }
    const provider = this.provider(id, settings)
    this.answering.add(id)
    this.browser.setBusy(id, true)
    setAnswering(id, true)
    try {
      return await provider.ask(request)
    } finally {
      this.answering.delete(id)
      this.browser.setBusy(id, false)
      setAnswering(id, false)
    }
  }

  private provider(id: AiAgentId, settings: ReturnType<typeof loadSettings>['ai']): AiProvider {
    let provider = this.providers.get(id)
    if (!provider) {
      const spec = AGENTS.find((a) => a.id === id)
      if (!spec) throw new Error(t('ai.unknownAgent', { id }))
      const { path } = spec.settings(settings)
      provider = spec.create({
        path,
        // Read before each message: a model picked mid-conversation applies from the next one.
        model: () => spec.settings(loadSettings().ai).model,
        onModelRefused: (model) => markModelRefused(id, model),
        // Per-agent folder outside the project; nothing is written into the repo.
        workDir: join(app.getPath('userData'), 'ai-workspace', id),
        browserMcp: () => this.browser.mcp(id),
        reviewTool: (tool, input, options) => this.browser.reviewTool(id, tool, input, options)
      })
      this.providers.set(id, provider)
    }
    return provider
  }

  stop(agent?: AiAgentId): void {
    for (const [id, p] of this.providers) if (!agent || id === agent) p.stop()
  }

  reset(): void {
    for (const p of this.providers.values()) p.reset()
  }

  dispose(): void {
    for (const p of this.providers.values()) p.dispose()
    this.providers.clear()
  }
}

export function createAiProvider(browser: BrowserAccess): AiProvider {
  return new AgentHub(browser)
}
