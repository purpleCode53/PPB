import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { AiAgentId } from '@shared/types'

/**
 * Per-user settings. Stored in the OS app-data folder (e.g. ~/Library/Application Support/ppb),
 * never inside the project, so personal paths and preferences can't end up in git.
 * Environment variables override the file; see .env.example.
 */
export interface CliAgentSettings {
  /** Absolute path to the executable. Auto-detected when unset. */
  path?: string
  /** Model passed to the CLI (e.g. `sonnet`, `gpt-5.5`). The CLI's own default when unset. */
  model?: string
}

export interface Settings {
  ai: {
    /** Agent the AI panel starts with. */
    defaultAgent: AiAgentId
    claude: CliAgentSettings
    codex: CliAgentSettings
  }
  automation: {
    /**
     * Publish the CDP endpoint of PPB's tabs to `<userData>/automation/endpoint.json` at startup,
     * so external tools (Claude Code + Playwright MCP, Playwright scripts) can drive PPB.
     * Off by default: anyone who can read that file can control the user's tabs.
     */
    exposeEndpoint: boolean
  }
}

const DEFAULTS: Settings = {
  ai: { defaultAgent: 'claude', claude: {}, codex: {} },
  automation: { exposeEndpoint: false }
}

/** Settings files written before Codex support had `ai.claudePath` / `ai.model`. */
interface LegacyAi {
  claudePath?: string
  model?: string
}

/** In development, read the project's gitignored .env into process.env. Packaged builds ignore it. */
export function loadDevEnv(): void {
  if (app.isPackaged) return
  const file = join(app.getAppPath(), '.env')
  if (existsSync(file)) process.loadEnvFile(file)
}

export function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

export function loadSettings(): Settings {
  let file: Partial<Omit<Settings, 'ai'>> & { ai?: Partial<Settings['ai']> & LegacyAi } = {}
  try {
    if (existsSync(settingsPath())) file = JSON.parse(readFileSync(settingsPath(), 'utf8'))
  } catch (err) {
    console.warn(`[settings] ignoring unreadable ${settingsPath()}:`, err)
  }
  const fileAi = file.ai ?? {}
  const claude: CliAgentSettings = { path: fileAi.claudePath, model: fileAi.model, ...fileAi.claude }
  const codex: CliAgentSettings = { ...fileAi.codex }
  const env = process.env
  if (env.PPB_CLAUDE_PATH) claude.path = env.PPB_CLAUDE_PATH
  if (env.PPB_CLAUDE_MODEL) claude.model = env.PPB_CLAUDE_MODEL
  if (env.PPB_CODEX_PATH) codex.path = env.PPB_CODEX_PATH
  if (env.PPB_CODEX_MODEL) codex.model = env.PPB_CODEX_MODEL
  let defaultAgent = fileAi.defaultAgent ?? DEFAULTS.ai.defaultAgent
  if (env.PPB_AI_AGENT === 'claude' || env.PPB_AI_AGENT === 'codex') defaultAgent = env.PPB_AI_AGENT
  const ai: Settings['ai'] = { defaultAgent, claude, codex }
  const automation = { ...DEFAULTS.automation, ...file.automation }
  if (process.env.PPB_AUTOMATION_EXPOSE) automation.exposeEndpoint = process.env.PPB_AUTOMATION_EXPOSE === '1'
  return { ...DEFAULTS, ...file, ai, automation }
}

export function saveSettings(settings: Settings): void {
  mkdirSync(dirname(settingsPath()), { recursive: true })
  writeFileSync(settingsPath(), JSON.stringify(settings, null, 2))
}
