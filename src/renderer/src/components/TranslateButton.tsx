import { useEffect, useState } from 'react'
import type { TabInfo } from '@shared/types'
import { isTranslateLanguage, translateLanguageKey, type TranslatePrefs, type TranslateTabState } from '@shared/translate'
import { t, useT } from '../i18n'
import './TranslateButton.css'

const languageLabel = (code?: string): string => (isTranslateLanguage(code) ? t(translateLanguageKey(code)) : (code ?? ''))

/** How long a failure stays next to the button. */
const ERROR_MS = 10_000

/**
 * 번역 next to the address bar, shown when the page is in another language than the target (or is
 * translated / being translated). While translating it shows the progress and 취소; afterwards
 * 원문 보기. ▾ opens the native menu: translate again, target language.
 */
export function TranslateButton({ tab }: { tab: TabInfo | null }): React.JSX.Element | null {
  const t = useT()
  const [states, setStates] = useState<Record<number, TranslateTabState>>({})
  const [prefs, setPrefs] = useState<TranslatePrefs | null>(null)
  const [shownError, setShownError] = useState<string | null>(null)
  const api = window.translate
  const tabId = tab?.id ?? null

  useEffect(() => {
    void api.prefs().then(setPrefs)
    const offPrefs = api.onPrefs(setPrefs)
    const offState = api.onState((s) => setStates((all) => ({ ...all, [s.tabId]: s })))
    return () => {
      offPrefs()
      offState()
    }
  }, [api])

  // A tab seen for the first time: ask where it stands.
  useEffect(() => {
    if (tabId === null) return
    let live = true
    void api.state(tabId).then((s) => live && s && setStates((all) => (all[s.tabId] ? all : { ...all, [s.tabId]: s })))
    return () => {
      live = false
    }
  }, [api, tabId])

  const state = tabId !== null ? states[tabId] : undefined
  const error = state?.error ?? null
  useEffect(() => {
    setShownError(error)
    if (!error) return
    const timer = window.setTimeout(() => setShownError(null), ERROR_MS)
    return () => window.clearTimeout(timer)
  }, [error, tabId])

  if (!tab || tabId === null || !state) return null
  const status = state.status
  if (status === 'idle' && !state.offer && !shownError) return null

  const target = languageLabel(state.target ?? prefs?.target)
  const openMenu = (button: HTMLElement): void => {
    const r = button.getBoundingClientRect()
    void api.showMenu(tabId, r.left, r.bottom + 4)
  }
  const notes: string[] = []
  if (status === 'translated' && state.partial) notes.push(t('translateButton.partialNote'))
  if (status === 'translated' && state.failedPieces) notes.push(t('translateButton.failedNote', { count: state.failedPieces }))

  return (
    <div className="translate" role="group" aria-label={t('translateButton.group')}>
      {status === 'translating' ? (
        <>
          <span className="translate-progress" aria-live="polite">
            {t('translateButton.progress', { percent: state.progress ?? 0 })}
          </span>
          <button className="translate-main" onClick={() => void api.cancel(tabId)} title={t('translateButton.cancelTitle')}>
            {t('common.cancel')}
          </button>
        </>
      ) : status === 'translated' ? (
        <button
          className="translate-main on"
          onClick={() => void api.restore(tabId)}
          title={[t('translateButton.translatedTitle', { language: target }), ...notes].join('\n')}
        >
          {t('translateButton.showOriginal')}
          {notes.length ? <span className="translate-partial">{t('translateButton.partial')}</span> : null}
        </button>
      ) : state.offer ? (
        <button
          className="translate-main"
          onClick={() => void api.start(tabId)}
          title={
            state.pageLang
              ? t('translateButton.offerTitleDetected', { language: target, detected: state.pageLang })
              : t('translateButton.offerTitle', { language: target })
          }
        >
          {t('translateButton.translate')}
        </button>
      ) : null}
      {shownError && (
        <span className="translate-error" title={shownError} role="alert">
          {shownError}
        </span>
      )}
      <button className="translate-more" onClick={(e) => openMenu(e.currentTarget)} aria-label={t('translateButton.menu')} title={t('translateButton.menuTitle')}>
        ▾
      </button>
    </div>
  )
}
