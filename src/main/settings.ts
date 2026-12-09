import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * Per-user settings. Stored in the OS app-data folder (e.g. ~/Library/Application Support/ppb),
 * never inside the project, so personal paths and preferences can't end up in git.
 * Environment variables override the file; see .env.example.
 */
export interface Settings {
  ai: {
    provider: 'claude-cli'
    /** Absolute path to the `claude` executable. Auto-detected when unset. */
    claudePath?: string
    /** Model alias or ID passed to `claude --model`. The CLI's own default when unset. */
    model?: string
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

const DEFAULTS: Settings = { ai: { provider: 'claude-cli' }, automation: { exposeEndpoint: false } }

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
  let file: Partial<Settings> = {}
  try {
    if (existsSync(settingsPath())) file = JSON.parse(readFileSync(settingsPath(), 'utf8'))
  } catch (err) {
    console.warn(`[settings] ignoring unreadable ${settingsPath()}:`, err)
  }
  const ai = { ...DEFAULTS.ai, ...file.ai }
  if (process.env.PPB_CLAUDE_PATH) ai.claudePath = process.env.PPB_CLAUDE_PATH
  if (process.env.PPB_CLAUDE_MODEL) ai.model = process.env.PPB_CLAUDE_MODEL
  const automation = { ...DEFAULTS.automation, ...file.automation }
  if (process.env.PPB_AUTOMATION_EXPOSE) automation.exposeEndpoint = process.env.PPB_AUTOMATION_EXPOSE === '1'
  return { ...DEFAULTS, ...file, ai, automation }
}

export function saveSettings(settings: Settings): void {
  mkdirSync(dirname(settingsPath()), { recursive: true })
  writeFileSync(settingsPath(), JSON.stringify(settings, null, 2))
}
