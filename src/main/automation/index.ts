import { app } from 'electron'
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

  constructor(tabs: TabManager) {
    this.bridge = new CdpBridge(tabs)
  }

  /** Playwright MCP wired to this window's tabs, for one of the built-in AI agents. */
  async browserMcp(agent: BridgeClient): Promise<McpStdioServer> {
    const outputDir = join(app.getPath('userData'), 'ai-workspace', 'playwright')
    return playwrightMcpServer(await this.bridge.start(agent), outputDir)
  }

  /** While a client is busy (an agent answering), no other client can take the tabs over. */
  setBusy(client: BridgeClient, busy: boolean): void {
    this.bridge.setBusy(client, busy)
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
    this.bridge.stop()
    rmSync(endpointFile(), { force: true })
  }
}
