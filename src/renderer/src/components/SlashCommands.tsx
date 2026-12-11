import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { SavedCommand } from '@shared/types'
import { errorMessage } from '../errorMessage'
import './SlashCommands.css'
import { t, useLanguage, useT } from '../i18n'

const MAX_NAME = 30
const MAX_PROMPT = 4000

/** `/요` while typing the command name (no space yet); null otherwise. */
function slashQuery(input: string): string | null {
  const m = /^\/(\S*)$/.exec(input)
  return m ? m[1] : null
}

/** Commands for the typed name: prefix matches first, then names containing it. */
function matches(commands: SavedCommand[], query: string): SavedCommand[] {
  const q = query.toLowerCase()
  const prefix = commands.filter((c) => c.name.toLowerCase().startsWith(q))
  const inner = commands.filter((c) => !c.name.toLowerCase().startsWith(q) && c.name.toLowerCase().includes(q))
  return [...prefix, ...inner]
}

/** The same checks the main process makes, so the editor can show them inline. */
function validationError(list: SavedCommand[], index: number): string | null {
  const { name, prompt } = list[index]
  if (!name) return t('slash.errorName')
  if (/\s/.test(name)) return t('slash.errorSpace')
  if (name.length > MAX_NAME) return t('slash.errorNameLong', { max: MAX_NAME })
  const key = name.toLowerCase()
  if (list.some((c, i) => i !== index && c.name.toLowerCase() === key)) return t('slash.errorDuplicate', { name })
  if (!prompt.trim()) return t('slash.errorPrompt')
  if (prompt.length > MAX_PROMPT) return t('slash.errorPromptLong', { max: MAX_PROMPT })
  return null
}

export interface SlashCommands {
  /** The suggestion list, rendered above the composer input. */
  menu: React.ReactNode
  /** The add/edit/delete dialog, rendered over the panel. */
  manager: React.ReactNode
  openManager: () => void
  /** Call first in the composer's onKeyDown; true means the key was used by the menu. */
  handleKey: (e: React.KeyboardEvent<HTMLTextAreaElement>) => boolean
}

/**
 * Saved "/" commands for the AI panel composer. Typing `/` lists the saved commands; picking one
 * replaces the input with its prompt (the user's own text, sent like anything they type).
 * `/something` with no saved match is left alone and sent as plain text.
 */
export function useSlashCommands(
  input: string,
  setInput: (text: string) => void,
  inputRef: React.RefObject<HTMLTextAreaElement | null>
): SlashCommands {
  const [commands, setCommands] = useState<SavedCommand[]>([])
  const [selected, setSelected] = useState(0)
  /** Esc hides the menu for exactly this input; typing more shows it again. */
  const [dismissedFor, setDismissedFor] = useState<string | null>(null)
  const [managerOpen, setManagerOpen] = useState(false)

  // Again on a language change: until the user saves a list, the starter commands follow the language.
  const language = useLanguage()
  useEffect(() => {
    void window.browser.commands.list().then(setCommands)
  }, [language])

  const query = slashQuery(input)
  const items = useMemo(() => (query === null ? [] : matches(commands, query)), [commands, query])
  const open = items.length > 0 && dismissedFor !== input && !managerOpen

  // A new query starts at the best match.
  useEffect(() => setSelected(0), [query])
  // Esc only dismisses for the input it was pressed on; any edit forgets it.
  useEffect(() => {
    if (dismissedFor !== null && input !== dismissedFor) setDismissedFor(null)
  }, [input, dismissedFor])

  const pick = useCallback(
    (command: SavedCommand) => {
      setInput(command.prompt)
      const el = inputRef.current
      if (el) {
        el.focus()
        // Caret at the end so the user can add to the prompt right away.
        requestAnimationFrame(() => el.setSelectionRange(el.value.length, el.value.length))
      }
    },
    [setInput, inputRef]
  )

  // Stable, so the manager's mount effect (focus, Esc listener) runs once.
  const closeManager = useCallback(() => {
    setManagerOpen(false)
    inputRef.current?.focus()
  }, [inputRef])

  const handleKey = (e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open) return false
    // Korean (and other IME) input: keys during composition belong to the IME, not the menu.
    if (e.nativeEvent.isComposing || e.keyCode === 229) return false
    const index = Math.min(selected, items.length - 1)
    switch (e.key) {
      case 'ArrowDown':
        setSelected((index + 1) % items.length)
        break
      case 'ArrowUp':
        setSelected((index - 1 + items.length) % items.length)
        break
      case 'Enter':
      case 'Tab':
        if (e.shiftKey) return false
        pick(items[index])
        break
      case 'Escape':
        setDismissedFor(input)
        break
      default:
        return false
    }
    e.preventDefault()
    return true
  }

  const menu = open ? (
    <div className="slash-menu" role="listbox" aria-label={t('slash.saved')}>
      {items.map((c, i) => (
        <div
          key={c.name}
          role="option"
          aria-selected={i === Math.min(selected, items.length - 1)}
          className={i === Math.min(selected, items.length - 1) ? 'slash-item on' : 'slash-item'}
          // mousedown, not click: keep focus in the input.
          onMouseDown={(e) => {
            e.preventDefault()
            pick(c)
          }}
          onMouseEnter={() => setSelected(i)}
        >
          <span className="slash-name">/{c.name}</span>
          <span className="slash-prompt">{c.prompt}</span>
        </div>
      ))}
      <div
        className="slash-manage"
        onMouseDown={(e) => {
          e.preventDefault()
          setManagerOpen(true)
        }}
      >
        {t('slash.manage')}
      </div>
    </div>
  ) : null

  const manager = managerOpen ? (
    <CommandsManager
      commands={commands}
      onSaved={setCommands}
      onClose={closeManager}
    />
  ) : null

  return { menu, manager, openManager: () => setManagerOpen(true), handleKey }
}

interface ManagerProps {
  commands: SavedCommand[]
  onSaved: (commands: SavedCommand[]) => void
  onClose: () => void
}

/** Add, edit and delete saved commands. Changes are kept only when saved. */
function CommandsManager({ commands, onSaved, onClose }: ManagerProps): React.JSX.Element {
  const t = useT()
  const [draft, setDraft] = useState<SavedCommand[]>(() => commands.map((c) => ({ ...c })))
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)

  // Focus the first field on open, and Esc closes from anywhere while the dialog is up.
  useEffect(() => {
    listRef.current?.querySelector<HTMLInputElement>('.cmd-name')?.focus()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !e.isComposing) {
        e.preventDefault()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const errors = draft.map((_, i) => validationError(draft, i))
  const firstError = errors.find((e) => e !== null) ?? null

  function edit(index: number, patch: Partial<SavedCommand>): void {
    setDraft((d) => d.map((c, i) => (i === index ? { ...c, ...patch } : c)))
    setError(null)
  }

  function add(): void {
    setDraft((d) => [...d, { name: '', prompt: '' }])
    setError(null)
    // Focus the new row's name field once it renders.
    requestAnimationFrame(() => {
      const inputs = listRef.current?.querySelectorAll<HTMLInputElement>('.cmd-name')
      inputs?.[inputs.length - 1]?.focus()
    })
  }

  async function save(): Promise<void> {
    if (firstError) return setError(firstError)
    setSaving(true)
    try {
      const cleaned = draft.map((c) => ({ name: c.name.trim().replace(/^\/+/, ''), prompt: c.prompt.trim() }))
      onSaved(await window.browser.commands.save(cleaned))
      onClose()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="cmd-manager" role="dialog" aria-label={t('slash.manager')}>
      <header>
        <strong>{t('slash.manager')}</strong>
        <span className="cmd-help">{t('slash.help')}</span>
      </header>
      <div className="cmd-list" ref={listRef}>
        {draft.length === 0 && <p className="hint">{t('slash.none')}</p>}
        {draft.map((c, i) => (
          <div key={i} className={errors[i] && (c.name || c.prompt) ? 'cmd-row invalid' : 'cmd-row'}>
            <div className="cmd-row-head">
              <span className="cmd-slash">/</span>
              <input
                className="cmd-name"
                value={c.name}
                placeholder={t('slash.namePlaceholder')}
                maxLength={MAX_NAME + 1}
                onChange={(e) => edit(i, { name: e.target.value.replace(/^\/+/, '') })}
                aria-label={t('slash.nameLabel')}
              />
              <button
                type="button"
                className="cmd-delete"
                onClick={() => setDraft((d) => d.filter((_, j) => j !== i))}
                aria-label={t('slash.deleteLabel', { name: c.name })}
                title={t('common.delete')}
              >
                {t('common.delete')}
              </button>
            </div>
            <textarea
              className="cmd-prompt"
              value={c.prompt}
              placeholder={t('slash.promptPlaceholder')}
              rows={2}
              onChange={(e) => edit(i, { prompt: e.target.value })}
              aria-label={t('slash.promptLabel')}
            />
            {errors[i] && (c.name || c.prompt) && <div className="cmd-error">{errors[i]}</div>}
          </div>
        ))}
      </div>
      {error && <div className="cmd-error cmd-error-main">{error}</div>}
      <footer>
        <button type="button" className="cmd-add" onClick={add}>
          {t('slash.add')}
        </button>
        <span className="cmd-spacer" />
        <button type="button" onClick={onClose}>
          {t('common.cancel')}
        </button>
        <button type="button" className="cmd-save" onClick={() => void save()} disabled={saving}>
          {t('common.save')}
        </button>
      </footer>
    </div>
  )
}
