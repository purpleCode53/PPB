import { app, BrowserWindow, nativeTheme, webContents, type WebContents } from 'electron'
import { isBaseTheme, isHexColor, isThemeColor, THEME_IPC, type ThemeSettings } from '@shared/theme'
import { isNewTabUrl } from './internalPages'
import { updateTranslationPopupTheme } from './translate/pageScript'
import { handle } from './security'
import { loadSettings, saveTheme } from './settings'
import { t } from './i18n'

const INTERNAL_PAGE_WORLD = 1078

export function registerThemeIpc(): void {
  let theme = loadSettings().theme
  nativeTheme.themeSource = theme.base

  function sendInternalTheme(contents: WebContents): void {
    if (contents.isDestroyed()) return
    const url = contents.getURL()
    if (!isNewTabUrl(url)) return
    const { base, colors } = theme
    // Check again in the document so a navigation racing this update cannot affect a site.
    const state = JSON.stringify({ url, base, accent: colors[base].accent ?? '' })
    void contents.executeJavaScriptInIsolatedWorld(INTERNAL_PAGE_WORLD, [{ code: `
      (() => {
        const { url, base, accent } = ${state}
        if (location.href !== url) return
        const root = document.documentElement
        root.dataset.theme = base
        if (accent) root.style.setProperty('--custom-accent', accent)
        else root.style.removeProperty('--custom-accent')
      })()
    ` }]).catch(() => undefined)
  }

  app.on('web-contents-created', (_event, contents) => {
    contents.on('dom-ready', () => sendInternalTheme(contents))
  })

  function apply(next: ThemeSettings): void {
    saveTheme(next)
    const baseChanged = next.base !== theme.base
    theme = next
    nativeTheme.themeSource = theme.base
    for (const contents of webContents.getAllWebContents()) sendInternalTheme(contents)
    if (baseChanged) updateTranslationPopupTheme(theme.base)
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.webContents.isDestroyed()) win.webContents.send(THEME_IPC.changed, theme)
    }
  }

  handle(THEME_IPC.get, () => theme)
  handle(THEME_IPC.select, (_event, base: unknown) => {
    if (!isBaseTheme(base)) throw new Error(t('theme.errorPickTheme'))
    if (theme.base !== base) apply({ ...theme, base })
  })
  handle(THEME_IPC.color, (_event, base: unknown, key: unknown, color: unknown) => {
    if (!isBaseTheme(base) || !isThemeColor(key) || !isHexColor(color)) throw new Error(t('theme.errorInvalidColor'))
    apply({ ...theme, colors: { ...theme.colors, [base]: { ...theme.colors[base], [key]: color.toLowerCase() } } })
  })
  handle(THEME_IPC.reset, (_event, base: unknown) => {
    if (!isBaseTheme(base)) throw new Error(t('theme.errorPickTheme'))
    apply({ ...theme, colors: { ...theme.colors, [base]: {} } })
  })
}
