import type { AiAgentId } from './types'

/**
 * Model choice for the AI agents: the presets each picker offers, the check every model value
 * passes before it reaches a CLI, and the UI text (kept together for the move to i18n keys).
 */

export interface AiModelPreset {
  /** The value passed to the CLI (`claude --model`, Codex `model`). */
  id: string
  label: string
}

/**
 * The picker's list besides 기본값 and 직접 입력. Claude takes aliases that follow the latest
 * model of each family; Codex's list is replaced by the CLI's own (`model/list`) when it answers.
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

/** The name shown for a model: the preset's label, or the value itself. */
export function modelLabel(state: AiAgentModel | undefined, model: string | null = state?.model ?? null): string {
  if (!model) return MODEL_TEXT.defaultModel
  return state?.presets.find((p) => p.id === model)?.label ?? model
}

/** UI text for model choice, in one place. */
export const MODEL_TEXT = {
  defaultModel: '기본값',
  defaultHint: 'CLI 기본 모델',
  custom: '직접 입력…',
  customPlaceholder: '모델 이름 (예: claude-sonnet-5-5)',
  apply: '적용',
  cancel: '취소',
  pickerLabel: (agent: string) => `${agent} 모델`,
  pickerTitle: (agent: string, model: string) => `${agent} 모델: ${model} (눌러서 바꾸기)`,
  appliesNext: '다음 메시지부터 적용됩니다',
  busy: '답변 중에는 모델을 바꿀 수 없습니다',
  lockedByEnv: (variable: string) => `환경변수 ${variable}로 지정되어 있어 바꿀 수 없습니다`,
  invalid: '모델 이름은 100자 이하로, 영문, 숫자와 . _ - : / [ ] 만 쓸 수 있습니다.',
  envIgnored: (variable: string) => `환경변수 ${variable}의 값이 모델 이름으로 올바르지 않아 무시했습니다`,
  /** Translation runs on the panel's model; the CLI refused it. */
  translateUnavailable: (agent: string, model: string) =>
    `${agent} 모델 '${model}'을(를) 사용할 수 없어 번역하지 못했습니다. 보기 › AI 모델…이나 AI 패널에서 모델을 바꾸거나 기본값으로 되돌린 뒤 다시 번역하세요.`,
  saveFailed: '모델을 저장하지 못했습니다.',
  changedInChat: (model: string) => `모델 변경 · ${model}`,
  revert: '기본 모델로 되돌리기',
  restartedDefault: '기본 모델로 돌아가며 새 대화를 시작했습니다. 이전 대화 내용은 이어지지 않습니다.',
  /** The CLI couldn't switch models within the conversation, so it started a new one. */
  restarted: '이 CLI는 대화 중 모델 변경을 지원하지 않아 새 모델로 새 대화를 시작했습니다. 이전 대화 내용은 이어지지 않습니다.',
  /** A CLI refused the model (unknown, or the account may not use it). */
  unavailable: (model: string, detail: string) =>
    `모델 '${model}'을(를) 사용할 수 없습니다. 이름이 틀렸거나 이 계정에서 쓸 수 없는 모델입니다. 모델을 바꾸거나 기본값으로 되돌리세요.\n(CLI: ${detail})`,
  settingsTitle: 'AI 모델',
  settingsHint: '에이전트마다 사용할 모델입니다. 대화 중에 바꾸면 다음 메시지부터 적용됩니다.',
  close: '닫기'
} as const

/** The environment variable that overrides each agent's model. */
export const MODEL_ENV: Record<AiAgentId, string> = {
  claude: 'PPB_CLAUDE_MODEL',
  codex: 'PPB_CODEX_MODEL'
}
