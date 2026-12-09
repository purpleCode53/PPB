import { app } from 'electron'
import { join } from 'node:path'

/** A stdio MCP server entry in the shape Claude Code's `--mcp-config` expects. */
export interface McpStdioServer {
  type: 'stdio'
  command: string
  args: string[]
  env: Record<string, string>
}

/**
 * Tools of the bundled Playwright MCP server that are never offered to the AI.
 * `browser_run_code_unsafe` runs arbitrary Node code in the MCP process — page content could
 * prompt-inject its way to code execution on the user's machine.
 */
export const BLOCKED_PLAYWRIGHT_TOOLS = ['browser_run_code_unsafe']

/** Path to the bundled @playwright/mcp CLI (unpacked from the asar in packaged builds). */
function playwrightMcpCli(): string {
  const cli = join(app.getAppPath(), 'node_modules', '@playwright', 'mcp', 'cli.js')
  return app.isPackaged ? cli.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1') : cli
}

/**
 * Playwright MCP, attached to PPB's own tabs through the CDP bridge. It runs on Electron's
 * embedded Node (ELECTRON_RUN_AS_NODE), so users don't need Node or npx installed.
 */
export function playwrightMcpServer(cdpEndpoint: string, outputDir: string): McpStdioServer {
  return {
    type: 'stdio',
    command: process.execPath,
    args: [playwrightMcpCli(), '--cdp-endpoint', cdpEndpoint, '--output-dir', outputDir, '--codegen', 'none'],
    env: { ELECTRON_RUN_AS_NODE: '1' }
  }
}
