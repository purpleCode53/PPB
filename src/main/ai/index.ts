import { app } from 'electron'
import { join } from 'node:path'
import { loadSettings } from '../settings'
import { ClaudeCliProvider } from './claudeCli'
import type { AiProvider } from './provider'

export type { AiProvider } from './provider'

/** Builds the provider chosen in settings. New backends (e.g. an API-key provider) plug in here. */
export function createAiProvider(): AiProvider {
  const { ai } = loadSettings()
  switch (ai.provider) {
    case 'claude-cli':
    default:
      return new ClaudeCliProvider({
        claudePath: ai.claudePath,
        model: ai.model,
        workDir: join(app.getPath('userData'), 'ai-workspace')
      })
  }
}
