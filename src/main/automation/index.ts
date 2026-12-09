import { app } from 'electron'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { TabManager } from '../tabs'
import { CdpBridge } from './cdpBridge'
import { BLOCKED_PLAYWRIGHT_TOOLS, playwrightMcpServer, type McpStdioServer } from './playwrightMcp'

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

  endpoint(): Promise<string> {
    return this.bridge.start()
  }

  /** Playwright MCP wired to this window's tabs, for the built-in AI agent. */
  async browserMcp(): Promise<{ server: McpStdioServer; blockedTools: string[] }> {
    const outputDir = join(app.getPath('userData'), 'ai-workspace', 'playwright')
    return { server: playwrightMcpServer(await this.endpoint(), outputDir), blockedTools: BLOCKED_PLAYWRIGHT_TOOLS }
  }

  /**
   * Writes the endpoint (owner-only permissions) so external tools can connect, e.g.
   * `npx @playwright/mcp --cdp-endpoint <wsEndpoint>` or `chromium.connectOverCDP(wsEndpoint)`.
   */
  async publish(): Promise<string> {
    const wsEndpoint = await this.endpoint()
    mkdirSync(join(app.getPath('userData'), 'automation'), { recursive: true, mode: 0o700 })
    writeFileSync(endpointFile(), JSON.stringify({ wsEndpoint, pid: process.pid }, null, 2) + '\n', { mode: 0o600 })
    return wsEndpoint
  }

  stop(): void {
    this.bridge.stop()
    rmSync(endpointFile(), { force: true })
  }
}
