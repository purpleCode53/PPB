import type { AiAgentId } from './types'

/**
 * Model choice for the AI agents: the models each picker offers (as the agent's CLI reports them
 * for the signed-in account), the check every model value passes before it reaches a CLI.
 * The UI text is in src/shared/i18n (`model.*`).
 */

export interface AiModelPreset {
  /** The value passed to the CLI (`claude --model`, Codex `model`). */
  id: string
  /** The name the CLI gives the model, with its version when the CLI says it (`Opus 5.5`, `GPT-6.2-Sol`). Not translated. */
  label: string
  /**
   * The model ID the value runs on, when the CLI says and it isn't the value itself: Claude's
   * aliases (`opus` → `claude-opus-5-5`). Shown beside the label.
   */
  resolved?: string
}

/**
 * Where the agent's model list stands. Only `ready` lists models besides 기본값; in every other
 * state the picker offers 기본값 alone, because nothing says which models this account can use.
 */
export type AiModelListStatus = 'loading' | 'ready' | 'failed' | 'missing' | 'signedOut'

/** One agent's model as the UI sees it. */
export interface AiAgentModel {
  /** The model passed to the CLI; null = the CLI's own default (no model argument). */
  model: string | null
  /** The picker's list besides 기본값: what the CLI reported, less models the account refused. */
  presets: AiModelPreset[]
  /** How the list was read. */
  list: {
    status: AiModelListStatus
    /** Why the last read failed (CLI output, not translated), for `failed`. */
    error?: string
    /** When the list was last read successfully (ms since the epoch). */
    updatedAt?: number
  }
  /** The model 기본값 runs on, when the CLI says (`Opus 5.5`). */
  defaultModel?: AiModelPreset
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
  refresh: 'ai:refresh-models',
  changed: 'ai:models-changed'
} as const

export interface AiModelsApi {
  get(): Promise<AiModelsState>
  /** Saves the agent's model (null = CLI default). The next message uses it. Only listed models are accepted. */
  set(agent: AiAgentId, model: string | null): Promise<AiModelsState>
  /** Reads the agent's model list from its CLI again (all agents without one). */
  refresh(agent?: AiAgentId): Promise<AiModelsState>
  onChange(listener: (state: AiModelsState) => void): () => void
}

/**
 * Model names as the CLIs spell them: `opus`, `claude-sonnet-5-5`, `opus[1m]`, `gpt-6.2-sol`,
 * `provider/model:tag`. Letters, digits and `. _ - : / [ ]`, starting with a letter or digit.
 */
const MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,99}$/

export function isValidModel(value: unknown): value is string {
  return typeof value === 'string' && MODEL_PATTERN.test(value)
}

/** The model's name with what tells it apart: `Opus 5.5 · claude-opus-5-5`. */
export function presetName(preset: AiModelPreset): string {
  return preset.resolved ? `${preset.label} · ${preset.resolved}` : preset.label
}

/**
 * The short name shown for a model (panel face, transcript): the listed label, the value itself
 * when it isn't listed, `defaultLabel` for the CLI default (with the model it runs on, if known).
 */
export function modelLabel(state: AiAgentModel | undefined, defaultLabel: string, model: string | null = state?.model ?? null): string {
  if (!model) return state?.defaultModel ? `${defaultLabel} · ${state.defaultModel.label}` : defaultLabel
  return state?.presets.find((p) => p.id === model)?.label ?? model
}

/** The environment variable that overrides each agent's model. */
export const MODEL_ENV: Record<AiAgentId, string> = {
  claude: 'PPB_CLAUDE_MODEL',
  codex: 'PPB_CODEX_MODEL'
}
