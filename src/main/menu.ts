import { BaseWindow, BrowserWindow, dialog, Menu, type MenuItemConstructorOptions } from 'electron'
import { IPC, type UiCommand } from '@shared/types'
import { isIncognito } from './incognito'
import type { TabManager } from './tabs'

interface MenuDeps {
  /** The selected window's tabs, when the window belongs to PPB. */
  getTabs(win: Win): TabManager | undefined
  createWindow(incognito?: boolean): void
  /** Adds or removes the tab's page in the bookmarks. */
  toggleBookmark(tabs: TabManager, tabId: number): void
}

type Win = BrowserWindow | undefined

/** Menu clicks get the focused window as a BaseWindow; ours are all BrowserWindows. */
const asBrowserWindow = (win: BaseWindow | undefined): Win => (win instanceof BrowserWindow ? win : undefined)

/**
 * Chrome-style app menu and its keyboard shortcuts (macOS Chrome bindings; Cmd is Ctrl elsewhere).
 * Electron's default menu binds Cmd+W to "Close Window" and its zoom/reload/devtools roles act on
 * the browser UI rather than the page, so everything that targets a page goes to the active tab here.
 */
export function buildAppMenu({ getTabs, createWindow, toggleBookmark }: MenuDeps): void {
  const isMac = process.platform === 'darwin'
  const targetWindow = (win?: BaseWindow): Win => asBrowserWindow(win) ?? BrowserWindow.getFocusedWindow() ?? undefined
  const tabsFor = (win?: BaseWindow): TabManager | undefined => getTabs(targetWindow(win))

  /** Runs `fn` with the active tab, if there is one. */
  const onActive =
    (fn: (tabs: TabManager, id: number) => void) =>
    (_item: unknown, win?: BaseWindow): void => {
      const tabs = tabsFor(win)
      const id = tabs?.activeTabId
      if (tabs && id != null) fn(tabs, id)
    }
  const activeContents = (win?: BaseWindow): Electron.WebContents | undefined => {
    const tabs = tabsFor(win)
    const id = tabs?.activeTabId
    return id != null ? tabs?.webContentsOf(id) : undefined
  }
  /** Hands a command to the browser UI, moving keyboard focus there first (it may be in the page). */
  const toUi =
    (command: UiCommand) =>
    (_item: unknown, win: BaseWindow | undefined): void => {
      const target = targetWindow(win)
      if (!target) return
      if (isIncognito(target.webContents)) {
        if (command === 'passwords') return
        if (command === 'history' || command === 'downloads') {
          const message = command === 'history'
            ? '시크릿 창에서는 방문 기록을 볼 수 없습니다.'
            : '시크릿 창에서는 다운로드 목록을 볼 수 없습니다.'
          void dialog.showMessageBox(target, { message, buttons: ['확인'] })
          return
        }
      }
      target.webContents.focus()
      target.webContents.send(IPC.uiCommand, command)
    }

  const closeTab = (win: Win): void => {
    const tabs = tabsFor(win)
    const id = tabs?.activeTabId
    // Pinned tabs ignore Cmd+W (like Safari) so they aren't closed by habit; unpin them to close.
    if (tabs && id != null && tabs.isPinned(id)) return
    // Like Chrome, closing the last tab closes the window.
    if (!tabs || id == null || tabs.getState().tabs.length <= 1) return win?.close()
    tabs.close(id)
  }

  const savePage = async (win: Win): Promise<void> => {
    const wc = activeContents(win)
    if (!wc) return
    const name = (wc.getTitle() || 'page').replace(/[/\\?%*:|"<>]/g, '-').slice(0, 100)
    const options = {
      defaultPath: `${name}.html`,
      filters: [{ name: '웹페이지, 전체', extensions: ['html'] }]
    }
    const { canceled, filePath } = win
      ? await dialog.showSaveDialog(win, options)
      : await dialog.showSaveDialog(options)
    if (!canceled && filePath) await wc.savePage(filePath, 'HTMLComplete')
  }

  const viewSource = onActive((tabs, id) => {
    const url = tabs.webContentsOf(id)?.getURL()
    if (!url || url.startsWith('view-source:') || tabs.getState().tabs.find((t) => t.id === id)?.isNewTab) return
    tabs.create(`view-source:${url}`, tabs.ids().indexOf(id) + 1)
  })

  const openConsole = (_item: unknown, win?: BaseWindow): void => {
    const wc = activeContents(win)
    if (!wc) return
    const show = (): void =>
      void wc.devToolsWebContents?.executeJavaScript("DevToolsAPI.showPanel('console')").catch(() => {})
    if (wc.isDevToolsOpened()) return show()
    wc.once('devtools-opened', show)
    wc.openDevTools()
  }

  /** A shortcut with no menu entry of its own (an alternate key for a visible item). */
  const hidden = (accelerator: string, click: NonNullable<MenuItemConstructorOptions['click']>): MenuItemConstructorOptions => ({
    label: accelerator,
    accelerator,
    click,
    visible: false,
    acceleratorWorksWhenHidden: true
  })

  const tabNumberKeys: MenuItemConstructorOptions[] = Array.from({ length: 9 }, (_, i) =>
    // Cmd+1..8 pick that tab; Cmd+9 is always the last tab.
    hidden(`CmdOrCtrl+${i + 1}`, (_i, win) => tabsFor(win)?.activateAt(i === 8 ? -1 : i))
  )

  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    {
      label: '파일',
      submenu: [
        { label: '새 탭', accelerator: 'CmdOrCtrl+T', click: (_i, win) => tabsFor(win)?.create() ?? createWindow() },
        { label: '새 시크릿 창', accelerator: 'CmdOrCtrl+Shift+N', click: () => createWindow(true) },
        { label: '닫은 탭 다시 열기', accelerator: 'CmdOrCtrl+Shift+T', click: (_i, win) => tabsFor(win)?.reopenClosed() },
        { label: '위치 열기...', accelerator: 'CmdOrCtrl+L', click: toUi('focus-address') },
        { type: 'separator' },
        { label: '탭 닫기', accelerator: 'CmdOrCtrl+W', click: (_i, win) => closeTab(targetWindow(win)) },
        { label: '창 닫기', accelerator: 'CmdOrCtrl+Shift+W', click: (_i, win) => targetWindow(win)?.close() },
        { type: 'separator' },
        { label: '페이지를 다른 이름으로 저장...', accelerator: 'CmdOrCtrl+S', click: (_i, win) => void savePage(targetWindow(win)) },
        { type: 'separator' },
        { label: '인쇄...', accelerator: 'CmdOrCtrl+P', click: (_i, win) => activeContents(win)?.print() }
      ]
    },
    {
      label: '편집',
      submenu: [
        { role: 'undo', label: '실행 취소' },
        { role: 'redo', label: '실행 복귀' },
        { type: 'separator' },
        { role: 'cut', label: '잘라내기' },
        { role: 'copy', label: '복사' },
        { role: 'paste', label: '붙여넣기' },
        { role: 'pasteAndMatchStyle', label: '붙여넣고 스타일 일치시키기' },
        { role: 'delete', label: '삭제' },
        { role: 'selectAll', label: '모두 선택' },
        { type: 'separator' },
        { label: '찾기...', accelerator: 'CmdOrCtrl+F', click: toUi('find') },
        { label: '다음 찾기', accelerator: 'CmdOrCtrl+G', click: toUi('find-next') },
        { label: '이전 찾기', accelerator: 'CmdOrCtrl+Shift+G', click: toUi('find-previous') },
        { type: 'separator' },
        { label: '비밀번호 관리자...', click: toUi('passwords') }
      ]
    },
    {
      label: '보기',
      submenu: [
        { label: '새로고침', accelerator: 'CmdOrCtrl+R', click: onActive((t, id) => t.reload(id)) },
        {
          label: '강력 새로고침',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: onActive((t, id) => t.hardReload(id))
        },
        hidden('F5', onActive((t, id) => t.reload(id))),
        { type: 'separator' },
        { label: '실제 크기', accelerator: 'CmdOrCtrl+0', click: onActive((t, id) => t.zoom(id, 0)) },
        { label: '확대', accelerator: 'CmdOrCtrl+Plus', click: onActive((t, id) => t.zoom(id, 1)) },
        // Cmd+= is the unshifted key for "+".
        hidden('CmdOrCtrl+=', onActive((t, id) => t.zoom(id, 1))),
        { label: '축소', accelerator: 'CmdOrCtrl+-', click: onActive((t, id) => t.zoom(id, -1)) },
        { type: 'separator' },
        { label: '테마…', click: toUi('theme') },
        { label: 'AI 모델…', click: toUi('ai-models') },
        { label: '다운로드 보기', accelerator: 'CmdOrCtrl+Shift+J', click: toUi('downloads') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '전체 화면 전환' },
        { type: 'separator' },
        {
          label: '개발자',
          submenu: [
            { label: '소스 보기', accelerator: 'Alt+CmdOrCtrl+U', click: viewSource },
            { label: '개발자 도구', accelerator: 'Alt+CmdOrCtrl+I', click: (_i, win) => activeContents(win)?.toggleDevTools() },
            { label: '자바스크립트 콘솔', accelerator: 'Alt+CmdOrCtrl+J', click: openConsole },
            { type: 'separator' },
            // For working on PPB itself: devtools for the tab strip / toolbar / sidebar.
            {
              label: '브라우저 UI 개발자 도구',
              accelerator: 'Alt+Shift+CmdOrCtrl+I',
              click: (_i, win) => targetWindow(win)?.webContents.toggleDevTools()
            }
          ]
        }
      ]
    },
    {
      label: '방문 기록',
      submenu: [
        { label: '뒤로', accelerator: 'CmdOrCtrl+[', click: onActive((t, id) => t.back(id)) },
        { label: '앞으로', accelerator: 'CmdOrCtrl+]', click: onActive((t, id) => t.forward(id)) },
        { type: 'separator' },
        // Chrome's keys: Cmd+Y on macOS, Ctrl+H elsewhere (Ctrl+Y is redo there).
        { label: '전체 방문 기록 보기', accelerator: isMac ? 'Cmd+Y' : 'Ctrl+H', click: toUi('history') }
      ]
    },
    {
      label: '북마크',
      submenu: [
        { label: '이 페이지를 북마크에 추가/제거', accelerator: 'CmdOrCtrl+D', click: onActive((tabs, id) => toggleBookmark(tabs, id)) }
      ]
    },
    {
      label: '탭',
      submenu: [
        {
          label: '탭 고정/해제',
          click: onActive((t, id) => t.setPinned(id, !t.isPinned(id)))
        },
        { type: 'separator' },
        { label: '다음 탭 선택', accelerator: 'Alt+CmdOrCtrl+Right', click: (_i, win) => tabsFor(win)?.activateRelative(1) },
        { label: '이전 탭 선택', accelerator: 'Alt+CmdOrCtrl+Left', click: (_i, win) => tabsFor(win)?.activateRelative(-1) },
        hidden('Ctrl+Tab', (_i, win) => tabsFor(win)?.activateRelative(1)),
        hidden('Ctrl+Shift+Tab', (_i, win) => tabsFor(win)?.activateRelative(-1)),
        ...tabNumberKeys,
        { type: 'separator' },
        // Safari's "Show All Tabs" key; Chrome has no equivalent.
        { label: '모든 탭 보기', accelerator: 'CmdOrCtrl+Shift+\\', click: toUi('tab-overview') }
      ]
    },
    { role: 'windowMenu', label: '창' }
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
