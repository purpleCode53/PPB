import { app } from 'electron'
import { join } from 'node:path'
import { loadSettings } from '../settings'
import { ClaudeCliProvider } from './claudeCli'
import type { AiProvider } from './provider'
import type { McpStdioServer } from '../automation/playwrightMcp'

export type { AiMode, AiProvider } from './provider'

/** Builds the provider chosen in settings. New backends (e.g. an API-key provider) plug in here. */
export function createAiProvider(
  browserMcp: () => Promise<{ server: McpStdioServer; blockedTools: string[] }>
): AiProvider {
  const { ai } = loadSettings()
  switch (ai.provider) {
    case 'claude-cli':
    default:
      return new ClaudeCliProvider({
        claudePath: ai.claudePath,
        model: ai.model,
        workDir: join(app.getPath('userData'), 'ai-workspace'),
        browserMcp
      })
  }
}
