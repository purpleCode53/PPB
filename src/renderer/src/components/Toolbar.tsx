import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { CapturePreview, TabInfo } from '@shared/types'
import { errorMessage } from '../errorMessage'
import { BookmarkStar } from './Bookmarks'
import { TranslateButton } from './TranslateButton'
import { useT } from '../i18n'

interface Props {
  tab: TabInfo | null
  sidebarOpen: boolean
  incognito?: boolean
  aiAvailable: boolean
  onToggleSidebar: () => void
  onCaptured: (preview: CapturePreview) => void
  overviewOpen: boolean
  onToggleOverview: () => void
  /** The AI agent answering (it may be driving the tabs), or null. */
  aiBusy?: string | null
  /** Stops the agent at once and hands the browser back to the user. */
  onTakeOver?: () => void
  /** Buttons that come and go on their own (e.g. downloads), before the AI button. */
  extraButtons?: React.ReactNode
}

export function Toolbar({
  tab,
  sidebarOpen,
  incognito,
  aiAvailable,
  onToggleSidebar,
  onCaptured,
  overviewOpen,
  onToggleOverview,
  aiBusy,
  onTakeOver,
  extraButtons
}: Props): React.JSX.Element {
  const t = useT()
  const api = window.browser.tabs
  const [input, setInput] = useState('')
  const [editing, setEditing] = useState(false)
  const [captureError, setCaptureError] = useState<string | null>(null)
  const [capturing, setCapturing] = useState(false)
  useEffect(() => window.browser.capture.onStarted(() => setCapturing(true)), [])
  const hideTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(hideTimer.current), [])

  const openCaptureMenu = async (button: HTMLElement): Promise<void> => {
    const r = button.getBoundingClientRect()
    window.clearTimeout(hideTimer.current)
    setCaptureError(null)
    try {
      const preview = await window.browser.capture.showMenu(r.left, r.bottom + 4)
      if (preview) onCaptured(preview)
    } catch (err) {
      setCaptureError(errorMessage(err) ?? t('error.unknown'))
      hideTimer.current = window.setTimeout(() => setCaptureError(null), 6000)
    } finally {
      setCapturing(false)
    }
  }
  const inputRef = useRef<HTMLInputElement>(null)

  const tabUrl = tab?.url ?? ''

  // Another tab: show its address, dropping any half-typed text (it belonged to the old tab).
  useEffect(() => {
    setInput(tabUrl)
    // Only on a tab switch; URL changes of the same tab are handled below.
  }, [tab?.id])

  // Follow the page URL unless the user is typing.
  useEffect(() => {
    if (!editing) setInput(tabUrl)
  }, [tabUrl, editing])

  /** Esc while editing puts the tab's address back, all selected, like Chrome. Unedited, Esc does nothing. */
  const onAddressKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key !== 'Escape' || input === tabUrl) return
    // Handled here: don't let it also close the capture preview or other Esc listeners.
    e.preventDefault()
    e.stopPropagation()
    flushSync(() => setInput(tabUrl))
    e.currentTarget.select()
  }

  // Cmd+L: select the whole address, ready to type over.
  useEffect(
    () =>
      window.browser.onCommand((command) => {
        if (command !== 'focus-address') return
        inputRef.current?.focus()
        inputRef.current?.select()
      }),
    []
  )

  // A fresh tab is ready to type into, like other browsers.
  useEffect(() => {
    if (tab?.isNewTab) inputRef.current?.focus()
  }, [tab?.id, tab?.isNewTab])

  return (
    <div className={incognito ? 'toolbar incognito' : 'toolbar'}>
      <button disabled={!tab?.canGoBack} onClick={() => tab && void api.back(tab.id)} aria-label={t('toolbar.back')}>
        ‹
      </button>
      <button disabled={!tab?.canGoForward} onClick={() => tab && void api.forward(tab.id)} aria-label={t('toolbar.forward')}>
        ›
      </button>
      <button disabled={!tab} onClick={() => tab && void api.reload(tab.id)} aria-label={t('toolbar.reload')}>
        ↻
      </button>
      <form
        className="address"
        onSubmit={(e) => {
          e.preventDefault()
          if (tab) void api.navigate(tab.id, input)
          ;(document.activeElement as HTMLElement | null)?.blur()
        }}
      >
        <input
          ref={inputRef}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onFocus={(e) => {
            setEditing(true)
            e.target.select()
          }}
          onBlur={() => setEditing(false)}
          onKeyDown={onAddressKeyDown}
          placeholder={t('toolbar.addressPlaceholder')}
          autoComplete={incognito ? 'off' : undefined}
          spellCheck={false}
        />
      </form>
      <BookmarkStar tab={tab} />
      {aiAvailable && <TranslateButton tab={tab} />}
      {capturing && <span className="capture-status">{t('toolbar.capturing')}</span>}
      {captureError && <span className="capture-status error">{t('toolbar.captureFailed', { error: captureError })}</span>}
      <button disabled={!tab || capturing} onClick={(e) => void openCaptureMenu(e.currentTarget)} aria-label={t('toolbar.capture')} title={t('toolbar.captureTitle')}>
        ⧉
      </button>
      <button
        className={overviewOpen ? 'on' : ''}
        onClick={onToggleOverview}
        aria-label={t('toolbar.showAllTabs')}
        title={t('toolbar.showAllTabsTitle')}
      >
        <svg className="toolbar-icon" viewBox="0 0 16 16" aria-hidden="true">
          <rect x="2" y="2.5" width="5" height="4.5" rx="1" />
          <rect x="9" y="2.5" width="5" height="4.5" rx="1" />
          <rect x="2" y="9" width="5" height="4.5" rx="1" />
          <rect x="9" y="9" width="5" height="4.5" rx="1" />
        </svg>
      </button>
      {extraButtons}
      {aiBusy && (
        <button
          className="ai-driving-pill"
          onClick={onTakeOver}
          title={t('toolbar.takeOverTitle')}
        >
          {t('toolbar.agentWorking', { agent: aiBusy })}
        </button>
      )}
      {incognito && <span className="incognito-badge">{t('toolbar.incognito')}</span>}
      {aiAvailable && (
        <button className={sidebarOpen ? 'on' : ''} onClick={onToggleSidebar} aria-label={t('toolbar.aiPanel')}>
          AI
        </button>
      )}
    </div>
  )
}
