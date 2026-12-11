import { useEffect, useRef, useState } from 'react'
import { MODEL_ENV, MODEL_TEXT, modelLabel, type AiAgentModel, type AiModelsState } from '@shared/aiModels'
import type { AiAgentId } from '@shared/types'
import './AiModelPicker.css'

const DEFAULT = ''

/** Each agent's model, kept in step across the panel, the AI 모델 dialog and other windows. */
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
  const [error, setError] = useState<string | null>(null)
  const model = state?.model ?? null
  const presets = state?.presets ?? []
  const locked = !!state?.lockedByEnv
  // Answering in this window (busy) or in any window (state.answering, from the main process).
  const answering = busy || !!state?.answering
  const disabled = !state || answering || locked
  const reason = locked
    ? MODEL_TEXT.lockedByEnv(MODEL_ENV[agent])
    : answering
      ? MODEL_TEXT.busy
      : state?.envIgnored
        ? `${MODEL_TEXT.envIgnored(MODEL_ENV[agent])} · ${MODEL_TEXT.appliesNext}`
        : MODEL_TEXT.appliesNext
  const label = modelLabel(state)

  function save(next: string | null): void {
    setError(null)
    void window.browser.aiModels.set(agent, next).catch(() => setError(MODEL_TEXT.saveFailed))
  }

  return (
    <span className={`model-select${compact ? ' compact' : ''}`} title={`${MODEL_TEXT.pickerTitle(agentLabel, label)} · ${reason}`}>
      <select
        value={model ?? DEFAULT}
        disabled={disabled}
        aria-label={MODEL_TEXT.pickerLabel(agentLabel)}
        aria-description={reason}
        onChange={(e) => {
          const value = e.currentTarget.value
          save(value === DEFAULT ? null : value)
        }}
      >
        <option value={DEFAULT}>
          {MODEL_TEXT.defaultModel} ({MODEL_TEXT.defaultHint})
        </option>
        {presets.map((p) => (
          <option key={p.id} value={p.id}>
            {p.label}
          </option>
        ))}
        {model && !presets.some((p) => p.id === model) && <option value={model} disabled>{model}</option>}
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
        <h2 id="model-dialog-title">{MODEL_TEXT.settingsTitle}</h2>
        <button type="button" onClick={onClose} aria-label={MODEL_TEXT.close}>
          ×
        </button>
      </header>
      <p className="model-dialog-note">{MODEL_TEXT.settingsHint}</p>
      {agents.map((a) => (
        <div className="model-dialog-row" key={a.id}>
          <span className="model-dialog-agent">{a.label}</span>
          <ModelSelect agent={a.id} agentLabel={a.label} state={models?.[a.id]} />
          {models?.[a.id].lockedByEnv ? (
            <span className="model-dialog-locked">{MODEL_TEXT.lockedByEnv(MODEL_ENV[a.id])}</span>
          ) : models?.[a.id].answering ? (
            <span className="model-dialog-locked">{MODEL_TEXT.busy}</span>
          ) : (
            models?.[a.id].envIgnored && <span className="model-dialog-locked">{MODEL_TEXT.envIgnored(MODEL_ENV[a.id])}</span>
          )}
        </div>
      ))}
    </dialog>
  )
}
