import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { normalizeTheme, type ThemeSettings } from '@shared/theme'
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
  theme: ThemeSettings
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
  theme: normalizeTheme(null),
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

type SettingsFile = Partial<Omit<Settings, 'ai'>> & { ai?: Partial<Settings['ai']> & LegacyAi }

function readSettingsFile(): SettingsFile {
  try {
    if (existsSync(settingsPath())) {
      const file = JSON.parse(readFileSync(settingsPath(), 'utf8'))
      if (file && typeof file === 'object' && !Array.isArray(file)) return file
    }
  } catch (err) {
    console.warn(`[settings] ignoring unreadable ${settingsPath()}:`, err)
  }
  return {}
}

export function loadSettings(): Settings {
  const file = readSettingsFile()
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
  return { ...DEFAULTS, ...file, ai, automation, theme: normalizeTheme(file.theme) }
}

export function saveTheme(theme: ThemeSettings): void {
  const path = settingsPath()
  mkdirSync(dirname(path), { recursive: true })
  // Preserve other preferences as written, including values overridden by environment variables.
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, JSON.stringify({ ...readSettingsFile(), theme }, null, 2), { mode: 0o600 })
  renameSync(temporary, path)
}
