import type { AiAgentId } from './types'

/**
 * Model choice for the AI agents: the presets each picker offers, the check every model value
 * passes before it reaches a CLI. The UI text is in src/shared/i18n (`model.*`).
 */

export interface AiModelPreset {
  /** The value passed to the CLI (`claude --model`, Codex `model`). */
  id: string
  label: string
}

/**
 * The picker's list besides 기본값. Claude takes aliases that follow the latest
 * model of each family; Codex's list is replaced by the CLI's own (`codex debug models`) when it answers.
 */
export const AI_MODEL_PRESETS: Record<AiAgentId, AiModelPreset[]> = {
  claude: [
    { id: 'opus', label: 'Opus' },
    { id: 'sonnet', label: 'Sonnet' },
    { id: 'haiku', label: 'Haiku' },
    { id: 'fable', label: 'Fable' }
  ],
  codex: [
    { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' },
    { id: 'gpt-6.2-astra', label: 'GPT-6.2-Astra' },
    { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' }
  ]
}

/**
 * Model names as the CLIs spell them: `opus`, `claude-sonnet-5-5`, `opus[1m]`, `gpt-6.2-sol`,
 * `provider/model:tag`. Letters, digits and `. _ - : / [ ]`, starting with a letter or digit.
 */
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/

export function isValidModel(value: unknown): value is string {
  return typeof value === 'string' && MODEL_PATTERN.test(value)
}

/** One agent's model as the UI sees it. */
export interface AiAgentModel {
  /** The model passed to the CLI; null = the CLI's own default (no model argument). */
  model: string | null
  /** The picker's list (presets, or what the CLI reported). */
  presets: AiModelPreset[]
  /** Set by a valid environment variable (PPB_CLAUDE_MODEL / PPB_CODEX_MODEL), which wins over the saved choice. */
  lockedByEnv: boolean
  /** The environment variable is set but isn't a model name, so it was ignored. */
  envIgnored: boolean
  /** The agent is answering now (in any window): the model can't change until it is done. */
  answering: boolean
}

export type AiModelsState = Record<AiAgentId, AiAgentModel>

export const AI_MODEL_IPC = {
  get: 'ai:models',
  set: 'ai:set-model',
  changed: 'ai:models-changed'
} as const

export interface AiModelsApi {
  get(): Promise<AiModelsState>
  /** Saves the agent's model (null = CLI default). The next message uses it. */
  set(agent: AiAgentId, model: string | null): Promise<AiModelsState>
  onChange(listener: (state: AiModelsState) => void): () => void
}

/** The name shown for a model: the preset's label, or the value itself (`defaultLabel` for the CLI default). */
export function modelLabel(state: AiAgentModel | undefined, defaultLabel: string, model: string | null = state?.model ?? null): string {
  if (!model) return defaultLabel
  return state?.presets.find((p) => p.id === model)?.label ?? model
}

/** The environment variable that overrides each agent's model. */
export const MODEL_ENV: Record<AiAgentId, string> = {
  claude: 'PPB_CLAUDE_MODEL',
  codex: 'PPB_CODEX_MODEL'
}
