import { useEffect, useState } from 'react'
import type { TabInfo } from '@shared/types'
import { TRANSLATE_LANGUAGES, type TranslatePrefs, type TranslateTabState } from '@shared/translate'
import './TranslateButton.css'

const languageLabel = (code?: string): string => TRANSLATE_LANGUAGES.find((l) => l.code === code)?.label ?? code ?? ''

/** How long a failure stays next to the button. */
const ERROR_MS = 10_000

/**
 * 번역 next to the address bar, shown when the page is in another language than the target (or is
 * translated / being translated). While translating it shows the progress and 취소; afterwards
 * 원문 보기. ▾ opens the native menu: translate again, target language.
 */
export function TranslateButton({ tab }: { tab: TabInfo | null }): React.JSX.Element | null {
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
  if (status === 'translated' && state.partial) notes.push('페이지가 길어 앞부분만 번역했습니다')
  if (status === 'translated' && state.failedPieces) notes.push(`${state.failedPieces}개 문장은 번역하지 못해 원문으로 남았습니다`)

  return (
    <div className="translate" role="group" aria-label="페이지 번역">
      {status === 'translating' ? (
        <>
          <span className="translate-progress" aria-live="polite">
            번역 중 {state.progress ?? 0}%
          </span>
          <button className="translate-main" onClick={() => void api.cancel(tabId)} title="번역을 멈추고 원문으로 돌아갑니다">
            취소
          </button>
        </>
      ) : status === 'translated' ? (
        <button
          className="translate-main on"
          onClick={() => void api.restore(tabId)}
          title={[`${target}(으)로 번역됨 · 누르면 원문으로 돌아갑니다`, ...notes].join('\n')}
        >
          원문 보기{notes.length ? <span className="translate-partial"> · 일부만 번역됨</span> : null}
        </button>
      ) : state.offer ? (
        <button
          className="translate-main"
          onClick={() => void api.start(tabId)}
          title={`이 페이지를 ${target}(으)로 번역${state.pageLang ? ` (감지된 언어: ${state.pageLang})` : ''}`}
        >
          번역
        </button>
      ) : null}
      {shownError && (
        <span className="translate-error" title={shownError} role="alert">
          {shownError}
        </span>
      )}
      <button className="translate-more" onClick={(e) => openMenu(e.currentTarget)} aria-label="번역 메뉴" title="번역 메뉴 (번역할 언어 등)">
        ▾
      </button>
    </div>
  )
}
