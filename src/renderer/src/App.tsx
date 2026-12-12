import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { PasswordOffer } from '@shared/types'
import { PasswordBar } from './components/PasswordBar'
import { PasswordManager } from './components/PasswordManager'
import { HistoryView } from './components/HistoryView'
import type { AiAttachment, CapturePreview as Preview, TabsState } from '@shared/types'
import { TabBar } from './components/TabBar'
import { Toolbar } from './components/Toolbar'
import { AiSidebar } from './components/AiSidebar'
import { CapturePreview } from './components/CapturePreview'
import { LoadErrorView } from './components/LoadErrorView'
import { FindBar } from './components/FindBar'
import { TabOverview } from './components/TabOverview'
import { BookmarksBar } from './components/Bookmarks'
import { SidebarResizer } from './components/SidebarResizer'
import { PanelDockControl, PanelDockPreview, usePanelDock } from './components/PanelDock'
import { DownloadBar, DownloadsButton, DownloadsPanel, useDownloads } from './components/Downloads'
import { ThemeDialog, useTheme } from './ThemeDialog'
import { AiModelDialog } from './components/AiModelPicker'

export function App(): React.JSX.Element {
  const [state, setState] = useState<TabsState>({ tabs: [], activeId: null })
  const regularWindow = state.incognito === false
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const mainRef = useRef<HTMLDivElement>(null)
  const dock = usePanelDock(mainRef)
  const docking = regularWindow && sidebarOpen && dock.preview !== null
  const [preview, setPreview] = useState<Preview | null>(null)
  /** Captures waiting in the AI panel's input (sent with the next question). */
  const [aiAttachments, setAiAttachments] = useState<AiAttachment[]>([])
  const [aiFocus, setAiFocus] = useState(0)
  const contentRef = useRef<HTMLDivElement>(null)
  const [findOpen, setFindOpen] = useState(false)
  const [findFocus, setFindFocus] = useState(0)
  const [findStep, setFindStep] = useState({ token: 0, forward: true })
  const [overviewOpen, setOverviewOpen] = useState(false)
  const [passwordsOpen, setPasswordsOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyFocus, setHistoryFocus] = useState(0)
  const theme = useTheme()
  const [themeOpen, setThemeOpen] = useState(false)
  const [modelsOpen, setModelsOpen] = useState(false)
  const [downloadsOpen, setDownloadsOpen] = useState(false)
  const downloads = useDownloads(regularWindow)
  /** The downloads dialog follows the same one-dialog-at-a-time rule as 방문 기록 and 비밀번호 관리자. */
  const openDownloads = useCallback(() => {
    setThemeOpen(false)
    setModelsOpen(false)
    setPasswordsOpen(false)
    setHistoryOpen(false)
    setDownloadsOpen(true)
  }, [])
  // Read from the menu-command listener, which is subscribed once.
  const downloadsOpenRef = useRef(downloadsOpen)
  downloadsOpenRef.current = downloadsOpen
  const toggleDownloads = useCallback(() => {
    if (downloadsOpenRef.current) setDownloadsOpen(false)
    else openDownloads()
  }, [openDownloads])
  /** The AI agent answering right now (it may be driving the tabs), for the toolbar's 멈추기. */
  const [aiBusy, setAiBusy] = useState<string | null>(null)
  const [takeOverToken, setTakeOverToken] = useState(0)
  const takeOver = useCallback(() => {
    setTakeOverToken((n) => n + 1)
    void window.browser.ai.takeOver()
  }, [])
  // A risky action waits for the user: make sure the panel with the question is visible.
  useEffect(() => window.browser.ai.onConfirm(() => setSidebarOpen(true)), [])
  /** Unanswered "save password?" offers, one per tab. */
  const [offers, setOffers] = useState<Record<number, PasswordOffer>>({})

  useEffect(
    () => window.browser.passwords.onOffer((offer) => setOffers((o) => ({ ...o, [offer.tabId]: offer }))),
    []
  )
  // Drop offers of tabs that are gone.
  useEffect(() => {
    setOffers((o) => {
      const open = new Set(state.tabs.map((t) => t.id))
      const kept = Object.values(o).filter((offer) => open.has(offer.tabId))
      return kept.length === Object.keys(o).length ? o : Object.fromEntries(kept.map((x) => [x.tabId, x]))
    })
  }, [state.tabs])
  const previewOpen = preview !== null

  useEffect(() => {
    void window.browser.tabs.getState().then(setState)
    return window.browser.tabs.onState(setState)
  }, [])

  // Read from the menu-command listener, which is subscribed once.
  const findOpenRef = useRef(findOpen)
  findOpenRef.current = findOpen

  // Cmd+F / Cmd+G / Cmd+Shift+G and Cmd+Shift+\ from the app menu. (Cmd+L is handled by the toolbar.)
  useEffect(
    () =>
      window.browser.onCommand((command) => {
        if (command === 'theme' || command === 'ai-models') {
          setHistoryOpen(false)
          setPasswordsOpen(false)
          setDownloadsOpen(false)
          setOverviewOpen(false)
          setThemeOpen(command === 'theme')
          return setModelsOpen(command === 'ai-models')
        }
        if (command === 'tab-overview') return setOverviewOpen((open) => !open)
        // One dialog at a time: opening one closes the others, so Esc never closes a hidden one.
        if (command === 'passwords') {
          setThemeOpen(false)
          setModelsOpen(false)
          setHistoryOpen(false)
          setDownloadsOpen(false)
          return setPasswordsOpen(true)
        }
        if (command === 'history') {
          setThemeOpen(false)
          setModelsOpen(false)
          setPasswordsOpen(false)
          setDownloadsOpen(false)
          setHistoryOpen(true)
          return setHistoryFocus((n) => n + 1)
        }
        if (command === 'downloads') return toggleDownloads()
        if (command !== 'find' && command !== 'find-next' && command !== 'find-previous') return
        // Opening the bar already searches for the last query, so only step when it was open.
        if (command !== 'find' && findOpenRef.current) {
          setFindStep((s) => ({ token: s.token + 1, forward: command === 'find-next' }))
        }
        setFindOpen(true)
        setFindFocus((n) => n + 1)
      }),
    []
  )

  const closeFind = useCallback(() => {
    setFindOpen(false)
    setFindStep({ token: 0, forward: true })
  }, [])

  // Find results belong to one page, so switching tabs closes the bar (the main process clears the highlights).
  useEffect(() => {
    closeFind()
  }, [state.activeId, closeFind])

  const active = state.tabs.find((t) => t.id === state.activeId) ?? null
  const loadError = active?.loadError ?? null
  // The native page view is drawn above all HTML; shrink it away while HTML must show there.
  const hidePageForUi = themeOpen || previewOpen || overviewOpen || passwordsOpen || historyOpen || downloadsOpen || loadError !== null
  const hidePageForUiRef = useRef(hidePageForUi)
  hidePageForUiRef.current = hidePageForUi
  /**
   * While a bookmark folder is open its menu sits over the page: the page view is moved away and a
   * still image of it (`url`; null when there is none) is shown in its place.
   */
  const [pageCover, setPageCover] = useState<{ url: string | null } | null>(null)
  const coverToken = useRef(0)
  const coverPage = useCallback(async (covered: boolean): Promise<void> => {
    const token = ++coverToken.current
    if (!covered) {
      setPageCover((cover) => {
        if (cover?.url) URL.revokeObjectURL(cover.url)
        return null
      })
      return
    }
    let url: string | null = null
    // Already hidden for other UI (error page, overview...): nothing to stand in for.
    const jpeg = hidePageForUiRef.current ? null : await window.browser.layout.pageSnapshot().catch(() => null)
    if (jpeg) {
      url = URL.createObjectURL(new Blob([new Uint8Array(jpeg)], { type: 'image/jpeg' }))
      // Decode first, so moving the page away never shows an empty frame.
      const image = new Image()
      image.src = url
      await image.decode().catch(() => undefined)
    }
    if (token !== coverToken.current) {
      if (url) URL.revokeObjectURL(url)
      return
    }
    setPageCover((cover) => {
      if (cover?.url) URL.revokeObjectURL(cover.url)
      return { url }
    })
  }, [])
  const hidePage = hidePageForUi || pageCover !== null || docking

  // The page itself is a native WebContentsView; keep it aligned with the empty content area.
  useLayoutEffect(() => {
    const el = contentRef.current
    if (!el) return
    const report = (): void => {
      if (hidePage) {
        window.browser.layout.setContentBounds({ x: 0, y: 0, width: 0, height: 0 })
        return
      }
      const r = el.getBoundingClientRect()
      const x = Math.round(r.left)
      const y = Math.round(r.top)
      window.browser.layout.setContentBounds({
        x,
        y,
        width: Math.round(r.right) - x,
        height: Math.round(r.bottom) - y
      })
    }
    const observer = new ResizeObserver(report)
    observer.observe(el)
    window.addEventListener('resize', report)
    report()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', report)
    }
  }, [hidePage, dock.side])

  const closePreview = useCallback(() => {
    setPreview((current) => {
      if (current) void window.browser.capture.discard(current.id)
      return null
    })
  }, [])

  const askAiAboutCapture = useCallback(async (id: number) => {
    const attachment = await window.browser.capture.attachToAi(id)
    setAiAttachments((list) => [...list, attachment])
    setPreview(null)
    setSidebarOpen(true)
    setAiFocus((n) => n + 1)
  }, [])

  return (
    <div className="app">
      <TabBar state={state} />
      <Toolbar
        tab={active}
        sidebarOpen={regularWindow && sidebarOpen}
        incognito={state.incognito}
        aiAvailable={regularWindow}
        onToggleSidebar={() => {
          dock.setPreview(null)
          setSidebarOpen((v) => !v)
        }}
        onCaptured={setPreview}
        overviewOpen={overviewOpen}
        onToggleOverview={() => setOverviewOpen((open) => !open)}
        aiBusy={aiBusy}
        onTakeOver={takeOver}
        extraButtons={regularWindow && <DownloadsButton entries={downloads} onOpen={toggleDownloads} />}
      />
      <BookmarksBar activeTabId={state.activeId} onCoverPage={coverPage} dialogOpen={themeOpen || historyOpen || passwordsOpen || downloadsOpen} />
      {regularWindow && <DownloadBar entries={downloads} onShowAll={openDownloads} />}
      {findOpen && <FindBar focusToken={findFocus} step={findStep} onClose={closeFind} />}
      {state.activeId !== null && offers[state.activeId] && (
        <PasswordBar
          key={offers[state.activeId].id}
          offer={offers[state.activeId]}
          onDone={() =>
            setOffers(({ [state.activeId as number]: _done, ...rest }) => rest)
          }
        />
      )}
      <div
        className="main"
        ref={mainRef}
        data-dock={regularWindow ? dock.side : undefined}
        style={{ '--panel-size': `${dock.size}px` } as React.CSSProperties}
      >
        <div className="content" ref={contentRef}>
          {pageCover?.url && !hidePageForUi && <img className="page-cover" src={pageCover.url} alt="" draggable={false} />}
          {loadError && active && (
            <LoadErrorView
              key={`${active.id}:${loadError.url}`}
              error={loadError}
              onRetry={() => void window.browser.tabs.reload(active.id)}
            />
          )}
        </div>
        {/* Kept mounted so the slide is cheap and the chat survives collapsing. */}
        {regularWindow && (
          <div className={sidebarOpen ? 'sidebar-slot open' : 'sidebar-slot'} inert={!sidebarOpen}>
            {sidebarOpen && (
              <SidebarResizer side={dock.side} size={dock.size} limits={dock.limits} onResize={dock.resize} onReset={dock.reset} />
            )}
            <AiSidebar
              dockControl={<PanelDockControl dock={dock} />}
              tab={active}
              tabs={state.tabs}
              attachments={aiAttachments}
              onAttachmentsChange={setAiAttachments}
              focusToken={aiFocus}
              takeOverToken={takeOverToken}
              onBusyChange={setAiBusy}
            />
          </div>
        )}
        {dock.preview?.side && <PanelDockPreview side={dock.preview.side} size={dock.previewSize} />}
        {overviewOpen && (
          <TabOverview
            state={state}
            onClose={() => setOverviewOpen(false)}
            keyboard={!previewOpen}
            live={!(themeOpen || modelsOpen || previewOpen || passwordsOpen || historyOpen || downloadsOpen || docking || pageCover !== null)}
          />
        )}
      </div>
      {themeOpen && theme && <ThemeDialog theme={theme} onClose={() => setThemeOpen(false)} />}
      {modelsOpen && <AiModelDialog onClose={() => setModelsOpen(false)} />}
      {preview && (
        <CapturePreview key={preview.id} preview={preview} onClose={closePreview} onAskAi={regularWindow ? askAiAboutCapture : undefined} />
      )}
      {regularWindow && historyOpen && <HistoryView focusToken={historyFocus} onClose={() => setHistoryOpen(false)} />}
      {passwordsOpen && <PasswordManager onClose={() => setPasswordsOpen(false)} />}
      {regularWindow && downloadsOpen && <DownloadsPanel entries={downloads} onClose={() => setDownloadsOpen(false)} />}
    </div>
  )
}
