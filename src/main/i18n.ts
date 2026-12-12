import { app, BrowserWindow, webContents, type WebContents } from 'electron'
import {
  I18N_IPC,
  isLanguage,
  languageForLocales,
  translate,
  type Language,
  type LanguageState,
  type MessageKey,
  type MessageParams
} from '@shared/i18n'
import { isNewTabUrl } from './internalPages'
import { handle } from './security'
import { envLanguage, loadSettings, saveLanguage } from './settings'

/**
 * The UI language in the main process: native menus, dialogs, errors shown in the UI, and the
 * bundled pages in tabs (new tab, incognito notice). The setting lives in settings.json
 * (`language`); until the user picks one, PPB follows the system language: the first of the OS's
 * preferred languages that PPB has, else English (see systemLocales).
 */

let current: Language | null = null
let chosen = false
const listeners = new Set<(language: Language) => void>()

/**
 * The system's locales, most preferred first. A `--lang` switch (tests, `electron . --lang=ko-KR`)
 * sets only app.getLocale(), so it wins over the OS list; otherwise the OS's preferred languages
 * (System Settings › Language & Region on macOS), and app.getLocale() when that list is empty.
 * Both are only meaningful once the app is ready.
 */
function systemLocales(): string[] {
  if (!app.isReady()) return []
  if (app.commandLine.hasSwitch('lang')) return [app.getLocale()]
  const preferred = app.getPreferredSystemLanguages()
  return preferred.length ? preferred : [app.getLocale()]
}

function resolve(): Language {
  const saved = loadSettings().language
  chosen = !!saved
  return saved ?? languageForLocales(systemLocales())
}

export function getLanguage(): Language {
  if (current === null || (!chosen && !app.isReady())) current = resolve()
  return current
}

/** A message in the current UI language. */
export function t(key: MessageKey, params?: MessageParams): string {
  return translate(getLanguage(), key, params)
}

/** Runs `listener` after every language change (the app menu is rebuilt this way). */
export function onLanguageChange(listener: (language: Language) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** True while a valid PPB_LANGUAGE pins the language: the menu is disabled and changes are refused. */
export function isLanguageLocked(): boolean {
  return envLanguage() !== undefined
}

function state(): LanguageState {
  return { language: getLanguage(), chosen, lockedByEnv: isLanguageLocked() }
}

/** Distinct world for internal-page scripts (src/main/theme.ts uses 1078). */
const INTERNAL_PAGE_WORLD = 1079

/** The bundled pages' text by element: `data-i18n` (text), `data-i18n-placeholder`, and the title. */
const INTERNAL_PAGE_KEYS: MessageKey[] = [
  'newtab.title',
  'newtab.searchPlaceholder',
  'incognito.title',
  'incognito.history',
  'incognito.kept',
  'incognito.visible'
]

/**
 * Puts the current language's text into a bundled page (new tab, incognito notice). Their CSP
 * allows no scripts, so the text is set from here like the theme (src/main/theme.ts).
 */
function sendInternalText(contents: WebContents): void {
  if (contents.isDestroyed()) return
  const url = contents.getURL()
  if (!isNewTabUrl(url)) return
  const lang = getLanguage()
  const text = Object.fromEntries(INTERNAL_PAGE_KEYS.map((key) => [key, translate(lang, key)]))
  const payload = JSON.stringify({ url, lang, text })
  void contents
    .executeJavaScriptInIsolatedWorld(INTERNAL_PAGE_WORLD, [
      {
        code: `
      (() => {
        const { url, lang, text } = ${payload}
        if (location.href !== url) return
        document.documentElement.lang = lang
        for (const el of document.querySelectorAll('[data-i18n]')) {
          const value = text[el.dataset.i18n]
          if (typeof value === 'string') el.textContent = value
        }
        for (const el of document.querySelectorAll('[data-i18n-placeholder]')) {
          const value = text[el.dataset.i18nPlaceholder]
          if (typeof value === 'string') el.placeholder = value
        }
        const title = document.querySelector('title')?.dataset.i18n
        if (title && typeof text[title] === 'string') document.title = text[title]
      })()
    `
      }
    ])
    .catch(() => undefined)
}

/** Call once when the app is ready. */
export function registerI18nIpc(): void {
  current = resolve()

  app.on('web-contents-created', (_event, contents) => {
    contents.on('dom-ready', () => sendInternalText(contents))
  })

  handle(I18N_IPC.get, () => state())
  handle(I18N_IPC.set, (_event, language: unknown) => {
    if (!isLanguage(language)) throw new Error(t('error.invalidLanguage'))
    if (isLanguageLocked()) throw new Error(t('error.languageLocked'))
    setLanguage(language)
  })
}

/**
 * Switches the UI language at once: saved to settings.json, then every window, the app menu (via
 * onLanguageChange) and open new-tab pages follow. Menus and dialogs opened later read it anyway.
 */
export function setLanguage(language: Language): void {
  if (!isLanguage(language) || isLanguageLocked()) return
  saveLanguage(language)
  const changed = language !== getLanguage()
  current = language
  chosen = true
  if (changed) {
    for (const listener of listeners) listener(language)
    for (const contents of webContents.getAllWebContents()) sendInternalText(contents)
  }
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.webContents.isDestroyed()) win.webContents.send(I18N_IPC.changed, state())
  }
}
