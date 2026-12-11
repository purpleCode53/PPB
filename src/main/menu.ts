import { BaseWindow, BrowserWindow, dialog, Menu, type MenuItemConstructorOptions } from 'electron'
import { IPC, type UiCommand } from '@shared/types'
import { LANGUAGES } from '@shared/i18n'
import { isIncognito } from './incognito'
import { getLanguage, isLanguageLocked, setLanguage, t } from './i18n'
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
          const message = command === 'history' ? t('menu.incognitoNoHistory') : t('menu.incognitoNoDownloads')
          void dialog.showMessageBox(target, { message, buttons: [t('common.ok')] })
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
      filters: [{ name: t('menu.webPageComplete'), extensions: ['html'] }]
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
      label: t('menu.file'),
      submenu: [
        { label: t('menu.newTab'), accelerator: 'CmdOrCtrl+T', click: (_i, win) => tabsFor(win)?.create() ?? createWindow() },
        { label: t('menu.newIncognitoWindow'), accelerator: 'CmdOrCtrl+Shift+N', click: () => createWindow(true) },
        { label: t('menu.reopenClosedTab'), accelerator: 'CmdOrCtrl+Shift+T', click: (_i, win) => tabsFor(win)?.reopenClosed() },
        { label: t('menu.openLocation'), accelerator: 'CmdOrCtrl+L', click: toUi('focus-address') },
        { type: 'separator' },
        { label: t('menu.closeTab'), accelerator: 'CmdOrCtrl+W', click: (_i, win) => closeTab(targetWindow(win)) },
        { label: t('menu.closeWindow'), accelerator: 'CmdOrCtrl+Shift+W', click: (_i, win) => targetWindow(win)?.close() },
        { type: 'separator' },
        { label: t('menu.savePageAs'), accelerator: 'CmdOrCtrl+S', click: (_i, win) => void savePage(targetWindow(win)) },
        { type: 'separator' },
        { label: t('menu.print'), accelerator: 'CmdOrCtrl+P', click: (_i, win) => activeContents(win)?.print() }
      ]
    },
    {
      label: t('menu.edit'),
      submenu: [
        { role: 'undo', label: t('menu.undo') },
        { role: 'redo', label: t('menu.redo') },
        { type: 'separator' },
        { role: 'cut', label: t('menu.cut') },
        { role: 'copy', label: t('menu.copy') },
        { role: 'paste', label: t('menu.paste') },
        { role: 'pasteAndMatchStyle', label: t('menu.pasteAndMatchStyle') },
        { role: 'delete', label: t('menu.delete') },
        { role: 'selectAll', label: t('menu.selectAll') },
        { type: 'separator' },
        { label: t('menu.find'), accelerator: 'CmdOrCtrl+F', click: toUi('find') },
        { label: t('menu.findNext'), accelerator: 'CmdOrCtrl+G', click: toUi('find-next') },
        { label: t('menu.findPrevious'), accelerator: 'CmdOrCtrl+Shift+G', click: toUi('find-previous') },
        { type: 'separator' },
        { label: t('menu.passwordManager'), click: toUi('passwords') }
      ]
    },
    {
      label: t('menu.view'),
      submenu: [
        { label: t('menu.reload'), accelerator: 'CmdOrCtrl+R', click: onActive((t, id) => t.reload(id)) },
        {
          label: t('menu.hardReload'),
          accelerator: 'CmdOrCtrl+Shift+R',
          click: onActive((t, id) => t.hardReload(id))
        },
        hidden('F5', onActive((t, id) => t.reload(id))),
        { type: 'separator' },
        { label: t('menu.actualSize'), accelerator: 'CmdOrCtrl+0', click: onActive((t, id) => t.zoom(id, 0)) },
        { label: t('menu.zoomIn'), accelerator: 'CmdOrCtrl+Plus', click: onActive((t, id) => t.zoom(id, 1)) },
        // Cmd+= is the unshifted key for "+".
        hidden('CmdOrCtrl+=', onActive((t, id) => t.zoom(id, 1))),
        { label: t('menu.zoomOut'), accelerator: 'CmdOrCtrl+-', click: onActive((t, id) => t.zoom(id, -1)) },
        { type: 'separator' },
        { label: t('menu.theme'), click: toUi('theme') },
        { label: t('menu.aiModels'), click: toUi('ai-models') },
        {
          label: t('menu.language'),
          submenu: [
            ...LANGUAGES.map(({ code, name }) => ({
              label: name,
              type: 'radio' as const,
              checked: code === getLanguage(),
              enabled: !isLanguageLocked(),
              click: () => setLanguage(code)
            })),
            // The same notice as a model pinned by PPB_CLAUDE_MODEL / PPB_CODEX_MODEL.
            ...(isLanguageLocked()
              ? [{ type: 'separator' as const }, { label: t('menu.languageLocked'), enabled: false }]
              : [])
          ]
        },
        { label: t('menu.showDownloads'), accelerator: 'CmdOrCtrl+Shift+J', click: toUi('downloads') },
        { type: 'separator' },
        { role: 'togglefullscreen', label: t('menu.toggleFullScreen') },
        { type: 'separator' },
        {
          label: t('menu.developer'),
          submenu: [
            { label: t('menu.viewSource'), accelerator: 'Alt+CmdOrCtrl+U', click: viewSource },
            { label: t('menu.devTools'), accelerator: 'Alt+CmdOrCtrl+I', click: (_i, win) => activeContents(win)?.toggleDevTools() },
            { label: t('menu.jsConsole'), accelerator: 'Alt+CmdOrCtrl+J', click: openConsole },
            { type: 'separator' },
            // For working on PPB itself: devtools for the tab strip / toolbar / sidebar.
            {
              label: t('menu.uiDevTools'),
              accelerator: 'Alt+Shift+CmdOrCtrl+I',
              click: (_i, win) => targetWindow(win)?.webContents.toggleDevTools()
            }
          ]
        }
      ]
    },
    {
      label: t('menu.history'),
      submenu: [
        { label: t('menu.back'), accelerator: 'CmdOrCtrl+[', click: onActive((t, id) => t.back(id)) },
        { label: t('menu.forward'), accelerator: 'CmdOrCtrl+]', click: onActive((t, id) => t.forward(id)) },
        { type: 'separator' },
        // Chrome's keys: Cmd+Y on macOS, Ctrl+H elsewhere (Ctrl+Y is redo there).
        { label: t('menu.showFullHistory'), accelerator: isMac ? 'Cmd+Y' : 'Ctrl+H', click: toUi('history') }
      ]
    },
    {
      label: t('menu.bookmarks'),
      submenu: [
        { label: t('menu.toggleBookmark'), accelerator: 'CmdOrCtrl+D', click: onActive((tabs, id) => toggleBookmark(tabs, id)) }
      ]
    },
    {
      label: t('menu.tab'),
      submenu: [
        {
          label: t('menu.togglePin'),
          click: onActive((t, id) => t.setPinned(id, !t.isPinned(id)))
        },
        { type: 'separator' },
        { label: t('menu.nextTab'), accelerator: 'Alt+CmdOrCtrl+Right', click: (_i, win) => tabsFor(win)?.activateRelative(1) },
        { label: t('menu.previousTab'), accelerator: 'Alt+CmdOrCtrl+Left', click: (_i, win) => tabsFor(win)?.activateRelative(-1) },
        hidden('Ctrl+Tab', (_i, win) => tabsFor(win)?.activateRelative(1)),
        hidden('Ctrl+Shift+Tab', (_i, win) => tabsFor(win)?.activateRelative(-1)),
        ...tabNumberKeys,
        { type: 'separator' },
        // Safari's "Show All Tabs" key; Chrome has no equivalent.
        { label: t('menu.showAllTabs'), accelerator: 'CmdOrCtrl+Shift+\\', click: toUi('tab-overview') }
      ]
    },
    { role: 'windowMenu', label: t('menu.window') }
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
