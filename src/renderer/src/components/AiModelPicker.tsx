import { useEffect, useRef, useState } from 'react'
import { MODEL_ENV, modelLabel, presetName, type AiAgentModel, type AiModelsState } from '@shared/aiModels'
import type { AiAgentId } from '@shared/types'
import { useT } from '../i18n'
import './AiModelPicker.css'

const DEFAULT = ''
/** The select's "read the list again" entry; not a model name (isValidModel), so it never reaches the CLI. */
const REFRESH = ':refresh'

type Translate = ReturnType<typeof useT>

/** Why the picker offers 기본값 alone, or null when the list is there. */
export function listNotice(t: Translate, agentLabel: string, state: AiAgentModel | undefined): string | null {
  switch (state?.list.status) {
    case undefined:
    case 'loading':
      return t('model.listLoading')
    case 'failed':
      return t('model.listFailed')
    case 'missing':
      return t('model.listMissing', { agent: agentLabel })
    case 'signedOut':
      return t('model.listSignedOut', { agent: agentLabel })
    default:
      return null
  }
}

/** Each agent's model, kept in step across the panel, the AI models dialog and other windows. */
export function useAiModels(): AiModelsState | null {
  const [state, setState] = useState<AiModelsState | null>(null)
  useEffect(() => {
    let current = true
    let received = false
    const stop = window.browser.aiModels.onChange((next) => {
      received = true
      if (current) setState(next)
    })
    void window.browser.aiModels.get().then((next) => {
      if (current && !received) setState(next)
    })
    return () => {
      current = false
      stop()
    }
  }, [])
  return state
}

interface ModelSelectProps {
  agent: AiAgentId
  agentLabel: string
  state: AiAgentModel | undefined
  /** Why the model can't be changed right now (an answer is running), if it can't. */
  busy?: boolean
  /** The panel's compact form (next to the agent tabs) or the dialog's full width. */
  compact?: boolean
}

/**
 * A native select whose popup can draw above the page view, with 기본값 and the agent's models.
 */
export function ModelSelect({ agent, agentLabel, state, busy = false, compact = false }: ModelSelectProps): React.JSX.Element {
  const t = useT()
  const [error, setError] = useState<string | null>(null)
  const model = state?.model ?? null
  const presets = state?.presets ?? []
  const locked = !!state?.lockedByEnv
  // Answering in this window (busy) or in any window (state.answering, from the main process).
  const answering = busy || !!state?.answering
  const disabled = !state || answering || locked
  const reason = locked
    ? t('model.lockedByEnv', { variable: MODEL_ENV[agent] })
    : answering
      ? t('model.busy')
      : state?.envIgnored
        ? `${t('model.envIgnored', { variable: MODEL_ENV[agent] })} · ${t('model.appliesNext')}`
        : t('model.appliesNext')
  const label = modelLabel(state, t('model.default'))
  const notice = listNotice(t, agentLabel, state)
  const status = state?.list.status
  const offList = !!model && !presets.some((p) => p.id === model)

  function save(next: string | null): void {
    setError(null)
    void window.browser.aiModels.set(agent, next).catch(() => setError(t('model.saveFailed')))
  }

  return (
    <span
      className={`model-select${compact ? ' compact' : ''}`}
      data-list={status ?? 'loading'}
      title={`${t('model.pickerTitle', { agent: agentLabel, model: label })} · ${reason}`}
    >
      <select
        value={model ?? DEFAULT}
        disabled={disabled}
        aria-label={t('model.pickerLabel', { agent: agentLabel })}
        aria-description={reason}
        onChange={(e) => {
          const value = e.currentTarget.value
          // The select is controlled: picking 새로 고침 leaves the shown model as it was.
          if (value === REFRESH) void window.browser.aiModels.refresh(agent).catch(() => {})
          else save(value === DEFAULT ? null : value)
        }}
      >
        <option value={DEFAULT}>
          {t('model.default')} ({state?.defaultModel ? t('model.defaultHintWith', { model: presetName(state.defaultModel) }) : t('model.defaultHint')})
        </option>
        {presets.map((p) => (
          <option key={p.id} value={p.id}>
            {presetName(p)}
          </option>
        ))}
        {offList && (
          <option value={model} disabled>
            {t('model.offList', { model })}
          </option>
        )}
        {notice && (
          <option value=":notice" disabled>
            {notice}
          </option>
        )}
        {status !== 'loading' && state && (
          <option value={REFRESH}>↻ {status === 'ready' ? t('model.listRefresh') : t('model.listRetry')}</option>
        )}
      </select>
      {compact && (
        <span className="model-select-face" aria-hidden="true">
          <span className="model-select-name">{label}</span>
          <span className="model-select-caret">▾</span>
        </span>
      )}
      {error && (
        <span className="model-error" role="alert">
          {error}
        </span>
      )}
    </span>
  )
}

/** The settings screen for models: one row per agent. Opened from 보기 → AI 모델…. */
export function AiModelDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const t = useT()
  const dialog = useRef<HTMLDialogElement>(null)
  const models = useAiModels()

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  const agents: { id: AiAgentId; label: string }[] = [
    { id: 'claude', label: 'Claude' },
    { id: 'codex', label: 'Codex' }
  ]

  return (
    <dialog className="model-dialog" ref={dialog} aria-labelledby="model-dialog-title" onCancel={onClose}>
      <header>
        <h2 id="model-dialog-title">{t('model.settingsTitle')}</h2>
        <button type="button" onClick={onClose} aria-label={t('common.close')}>
          ×
        </button>
      </header>
      <p className="model-dialog-note">{t('model.settingsHint')}</p>
      {agents.map((a) => (
        <div className="model-dialog-row" key={a.id}>
          <span className="model-dialog-agent">{a.label}</span>
          <ModelSelect agent={a.id} agentLabel={a.label} state={models?.[a.id]} />
          {models?.[a.id].lockedByEnv ? (
            <span className="model-dialog-locked">{t('model.lockedByEnv', { variable: MODEL_ENV[a.id] })}</span>
          ) : models?.[a.id].answering ? (
            <span className="model-dialog-locked">{t('model.busy')}</span>
          ) : (
            models?.[a.id].envIgnored && <span className="model-dialog-locked">{t('model.envIgnored', { variable: MODEL_ENV[a.id] })}</span>
          )}
          <ListStatus agent={a.id} agentLabel={a.label} state={models?.[a.id]} />
        </div>
      ))}
    </dialog>
  )
}

/** The dialog's line under each agent: why only 기본값 is offered, or an off-list saved model, and 다시 시도 / 새로 고침. */
function ListStatus({ agent, agentLabel, state }: { agent: AiAgentId; agentLabel: string; state: AiAgentModel | undefined }): React.JSX.Element {
  const t = useT()
  const [reading, setReading] = useState(false)
  const notice = listNotice(t, agentLabel, state)
  const status = state?.list.status ?? 'loading'
  const model = state?.model ?? null
  const offList = !!model && !state?.lockedByEnv && !state?.presets.some((p) => p.id === model)
  const busy = reading || status === 'loading'
  const text = busy ? t('model.listLoading') : [notice, offList ? t('model.offListHint', { model: model ?? '' }) : null].filter(Boolean).join(' · ')

  function refresh(): void {
    setReading(true)
    void window.browser.aiModels
      .refresh(agent)
      .catch(() => {})
      .finally(() => setReading(false))
  }

  return (
    <span className="model-dialog-status" data-list={status} title={state?.list.error}>
      <span>{text}</span>
      <button type="button" onClick={refresh} disabled={busy}>
        {status === 'ready' ? t('model.listRefresh') : t('model.listRetry')}
      </button>
    </span>
  )
}
