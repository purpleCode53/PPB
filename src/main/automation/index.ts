import { app, type WebContents } from 'electron'
import type { AiAgentId, ConfirmAnswer } from '@shared/types'
import type { ToolReview, ToolReviewOptions } from '../ai/provider'
import { SafetyGate } from '../safety/gate'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TabManager } from '../tabs'
import { CdpBridge, EXTERNAL_CLIENT, type BridgeClient } from './cdpBridge'
import { playwrightMcpServer, type McpStdioServer } from './playwrightMcp'

export { BLOCKED_PLAYWRIGHT_TOOLS } from './playwrightMcp'

function endpointFile(): string {
  return join(app.getPath('userData'), 'automation', 'endpoint.json')
}

/** Browser automation for one window: the CDP bridge over its tabs, started on first use. */
export class Automation {
  private readonly bridge: CdpBridge
  /** Risky agent actions wait here for the user (the confirmation card in this window's AI panel). */
  readonly safety: SafetyGate

  constructor(tabs: TabManager, ui: () => WebContents | null) {
    this.safety = new SafetyGate(ui, () => {
      const id = tabs.activeTabId
      const url = id === null ? '' : (tabs.webContentsOf(id)?.getURL() ?? '')
      try {
        return new URL(url).origin
      } catch {
        return ''
      }
    })
    this.bridge = new CdpBridge(tabs, this.safety)
  }

  /** Playwright MCP wired to this window's tabs, for one of the built-in AI agents. */
  async browserMcp(agent: AiAgentId): Promise<McpStdioServer> {
    const outputDir = join(app.getPath('userData'), 'ai-workspace', 'playwright')
    return playwrightMcpServer(await this.bridge.start(agent), await this.bridge.gateEndpoint(agent), outputDir)
  }

  /** While a client is busy (an agent answering), no other client can take the tabs over. */
  setBusy(client: BridgeClient, busy: boolean): void {
    this.bridge.setBusy(client, busy)
    if (!busy && client !== EXTERNAL_CLIENT) this.safety.endTurn(client as AiAgentId)
  }

  /** An AI agent is answering, so it may be driving the tabs right now. */
  agentBusy(): boolean {
    return this.bridge.agentBusy()
  }

  /** "멈추기": the agents lose the tabs at once (until their next task) and open questions are refused. */
  takeOver(): void {
    this.bridge.revokeAgents()
    this.safety.cancel('사용자가 에이전트를 멈추고 브라우저를 직접 조작합니다.') // i18n-ignore: told to the agent
  }

  reviewTool(agent: AiAgentId, tool: string, input: unknown, options?: ToolReviewOptions): Promise<ToolReview> {
    return this.safety.reviewTool(agent, tool, input, options)
  }

  /**
   * Writes the endpoint (owner-only permissions) so external tools can connect, e.g.
   * `npx @playwright/mcp --cdp-endpoint <wsEndpoint>` or `chromium.connectOverCDP(wsEndpoint)`.
   */
  async publish(): Promise<string> {
    const wsEndpoint = await this.bridge.start(EXTERNAL_CLIENT)
    mkdirSync(join(app.getPath('userData'), 'automation'), { recursive: true, mode: 0o700 })
    writeFileSync(endpointFile(), JSON.stringify({ wsEndpoint, pid: process.pid }, null, 2) + '\n', { mode: 0o600 })
    return wsEndpoint
  }

  stop(): void {
    this.safety.cancel('브라우저 창이 닫혔습니다.') // i18n-ignore: told to the agent
    this.bridge.stop()
    try {
      rmSync(endpointFile(), { force: true })
    } catch (error) {
      console.warn('[automation] could not remove the endpoint file:', error)
    }
  }
}
