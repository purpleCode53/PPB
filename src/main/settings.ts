import { app } from 'electron'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { normalizeTheme, type ThemeSettings } from '@shared/theme'
import { isLanguage, type Language } from '@shared/i18n'
import type { AiAgentId } from '@shared/types'
import { MODEL_ENV, isValidModel } from '@shared/aiModels'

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
  /** UI language (`ko`, `en`, …). Unset until the user picks one; PPB then follows the system language. */
  language?: Language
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

/** The agent's model from PPB_CLAUDE_MODEL / PPB_CODEX_MODEL, if set to a valid model name. */
export function envModel(agent: AiAgentId): string | undefined {
  const value = process.env[MODEL_ENV[agent]]
  return value && isValidModel(value) ? value : undefined
}

/** The variable is set but isn't a model name (ignored by loadSettings). */
export function envModelIgnored(agent: AiAgentId): boolean {
  return !!process.env[MODEL_ENV[agent]] && !envModel(agent)
}

export function loadSettings(): Settings {
  const file = readSettingsFile()
  const fileAi = file.ai ?? {}
  const claude: CliAgentSettings = { path: fileAi.claudePath, model: fileAi.model, ...fileAi.claude }
  const codex: CliAgentSettings = { ...fileAi.codex }
  const env = process.env
  if (env.PPB_CLAUDE_PATH) claude.path = env.PPB_CLAUDE_PATH
  if (env.PPB_CODEX_PATH) codex.path = env.PPB_CODEX_PATH
  // An environment model wins only when it is a model name; otherwise the saved choice stays.
  if (envModel('claude')) claude.model = envModel('claude')
  if (envModel('codex')) codex.model = envModel('codex')
  // A model goes to the CLI as an argument; a hand-edited value it couldn't take is dropped here.
  for (const [id, conf] of [['claude', claude], ['codex', codex]] as const) {
    if (conf.model === undefined || isValidModel(conf.model)) continue
    console.warn(`[settings] ignoring invalid ${id} model ${JSON.stringify(conf.model)}`)
    delete conf.model
  }
  let defaultAgent = fileAi.defaultAgent ?? DEFAULTS.ai.defaultAgent
  if (env.PPB_AI_AGENT === 'claude' || env.PPB_AI_AGENT === 'codex') defaultAgent = env.PPB_AI_AGENT
  const ai: Settings['ai'] = { defaultAgent, claude, codex }
  const automation = { ...DEFAULTS.automation, ...file.automation }
  if (process.env.PPB_AUTOMATION_EXPOSE) automation.exposeEndpoint = process.env.PPB_AUTOMATION_EXPOSE === '1'
  // PPB_LANGUAGE pins the UI language (tests, screenshots); otherwise only an allowed value counts.
  const language = envLanguage() ?? (isLanguage(file.language) ? file.language : undefined)
  return { ...DEFAULTS, ...file, ai, automation, theme: normalizeTheme(file.theme), language }
}

/** Writes the settings file; other preferences stay as written, including values overridden by environment variables. */
function writeSettingsFile(file: SettingsFile): void {
  const path = settingsPath()
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.tmp`
  writeFileSync(temporary, JSON.stringify(file, null, 2), { mode: 0o600 })
  renameSync(temporary, path)
}

/** The UI language from PPB_LANGUAGE, if set to an allowed value. It wins over and locks the saved choice; other values are ignored. */
export function envLanguage(): Language | undefined {
  const value = process.env.PPB_LANGUAGE
  return isLanguage(value) ? value : undefined
}

export function saveLanguage(language: Language): void {
  writeSettingsFile({ ...readSettingsFile(), language })
}

export function saveTheme(theme: ThemeSettings): void {
  writeSettingsFile({ ...readSettingsFile(), theme })
}

/** Saves an agent's model (`ai.<agent>.model`); undefined goes back to the CLI default. */
export function saveAgentModel(agent: AiAgentId, model: string | undefined): void {
  if (model !== undefined && !isValidModel(model)) throw new Error('invalid model')
  const file = readSettingsFile()
  const ai = { ...file.ai }
  const conf: CliAgentSettings = { ...ai[agent], model }
  if (model === undefined) delete conf.model
  // The pre-Codex `ai.model` was Claude's; the saved choice replaces it.
  if (agent === 'claude') delete ai.model
  writeSettingsFile({ ...file, ai: { ...ai, [agent]: conf } })
}
