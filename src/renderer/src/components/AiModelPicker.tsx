import { useEffect, useRef, useState } from 'react'
import { MODEL_ENV, MODEL_TEXT, isValidModel, modelLabel, type AiAgentModel, type AiModelsState } from '@shared/aiModels'
import type { AiAgentId } from '@shared/types'
import './AiModelPicker.css'

const DEFAULT = ''
const CUSTOM = '\u0000custom'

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
 * A native select (its popup draws above the page view, which HTML can't cover) with 기본값,
 * the agent's models and 직접 입력; 직접 입력 turns into a text field until applied or cancelled.
 */
export function ModelSelect({ agent, agentLabel, state, busy = false, compact = false }: ModelSelectProps): React.JSX.Element {
  const [custom, setCustom] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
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

  useEffect(() => {
    if (custom !== null) inputRef.current?.focus()
  }, [custom !== null])

  // An answer started: leave the text field (nothing was applied).
  useEffect(() => {
    if (answering) setCustom(null)
  }, [answering])

  function save(next: string | null): void {
    setError(null)
    window.browser.aiModels.set(agent, next).then(
      () => setCustom(null),
      () => setError(MODEL_TEXT.saveFailed)
    )
  }

  function applyCustom(): void {
    const value = (custom ?? '').trim()
    if (!value) return setCustom(null)
    if (!isValidModel(value)) return setError(MODEL_TEXT.invalid)
    save(value)
  }

  if (custom !== null) {
    return (
      // Not a <form>: in the panel this sits inside the composer's form, and forms can't nest.
      <div className={`model-select custom${compact ? ' compact' : ''}`} role="group">
        <input
          ref={inputRef}
          value={custom}
          onChange={(e) => {
            setCustom(e.target.value)
            setError(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              e.stopPropagation()
              applyCustom()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              setCustom(null)
              setError(null)
            }
          }}
          placeholder={MODEL_TEXT.customPlaceholder}
          aria-label={MODEL_TEXT.pickerLabel(agentLabel)}
          aria-invalid={!!error}
          spellCheck={false}
          // No maxLength: a cut-off paste would save a different model; isValidModel refuses > 100.
        />
        <button type="button" onClick={applyCustom}>
          {MODEL_TEXT.apply}
        </button>
        <button
          type="button"
          onClick={() => {
            setCustom(null)
            setError(null)
          }}
        >
          {MODEL_TEXT.cancel}
        </button>
        {error && (
          <span className="model-error" role="alert">
            {error}
          </span>
        )}
      </div>
    )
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
          if (value === CUSTOM) return setCustom(model && !presets.some((p) => p.id === model) ? model : '')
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
        {model && !presets.some((p) => p.id === model) && <option value={model}>{model}</option>}
        <option value={CUSTOM}>{MODEL_TEXT.custom}</option>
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
