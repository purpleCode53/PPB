/**
 * Page translation (the toolbar's 번역 button, right-click → 선택한 내용 번역). The AI panel's
 * agent does the translating, in one-off calls apart from the chat (src/main/translate).
 * Kept apart from types.ts so the feature stays in its own files.
 */
import type { MessageKey } from './i18n'

/**
 * Languages a page can be translated into. `code` is a BCP 47 tag; its base (`zh`) is what detection
 * compares. `english` names the language in the AI prompt; the menus name it with `translateLanguageKey`.
 */
export const TRANSLATE_LANGUAGES = [
  { code: 'ko', english: 'Korean' },
  { code: 'en', english: 'English' },
  { code: 'ja', english: 'Japanese' },
  { code: 'zh-CN', english: 'Simplified Chinese' },
  { code: 'zh-TW', english: 'Traditional Chinese' },
  { code: 'es', english: 'Spanish' },
  { code: 'fr', english: 'French' },
  { code: 'de', english: 'German' }
] as const

export type TranslateLanguage = (typeof TRANSLATE_LANGUAGES)[number]['code']

export const DEFAULT_TRANSLATE_TARGET: TranslateLanguage = 'ko'

export function isTranslateLanguage(value: unknown): value is TranslateLanguage {
  return TRANSLATE_LANGUAGES.some((l) => l.code === value)
}

/**
 * The target until the user picks one: the UI language when pages can be translated into it
 * (English UI → English, like Chrome), else Korean.
 */
export function defaultTranslateTarget(uiLanguage: string): TranslateLanguage {
  return isTranslateLanguage(uiLanguage) ? uiLanguage : DEFAULT_TRANSLATE_TARGET
}

/** The message key naming a target language in the UI. */
export function translateLanguageKey(code: TranslateLanguage): MessageKey {
  return `translateLang.${code}`
}

/** Where one tab's translation stands, as the toolbar shows it. */
export interface TranslateTabState {
  tabId: number
  /** The page's language looks different from the target: show the 번역 button. */
  offer: boolean
  /** Detected language of the page (base tag such as `en`, `ja`), if known. */
  pageLang?: string
  status: 'idle' | 'translating' | 'translated'
  /** 0–100 while translating. */
  progress?: number
  /** The page was longer than the limit: only its first part was translated. */
  partial?: boolean
  /** Some pieces could not be translated (they stay in the original language). */
  failedPieces?: number
  /** Why the last attempt failed, as a sentence for the user. Cleared by the next attempt. */
  error?: string
  /** The language the page was (or is being) translated into. */
  target?: TranslateLanguage
}

export interface TranslatePrefs {
  target: TranslateLanguage
}

/** `window.translate` in the UI renderer (src/preload/translate.ts). */
export interface TranslateApi {
  /** The current state of a tab (null for an unknown tab). */
  state(tabId: number): Promise<TranslateTabState | null>
  onState(listener: (state: TranslateTabState) => void): () => void
  prefs(): Promise<TranslatePrefs>
  onPrefs(listener: (prefs: TranslatePrefs) => void): () => void
  /** Translates the tab's page (asks for consent the first time). */
  start(tabId: number): Promise<void>
  /** Stops a translation in progress and puts the original text back. */
  cancel(tabId: number): Promise<void>
  /** Puts the original text back. */
  restore(tabId: number): Promise<void>
  /** Pops up the native menu (target language, translate again, ...) at (x, y). */
  showMenu(tabId: number, x: number, y: number): Promise<void>
  /** The agent selected in the AI panel; translation follows it. */
  setAgent(agent: string): void
}

export const TRANSLATE_IPC = {
  state: 'translate:state',
  stateChanged: 'translate:state-changed',
  prefs: 'translate:prefs',
  prefsChanged: 'translate:prefs-changed',
  start: 'translate:start',
  cancel: 'translate:cancel',
  restore: 'translate:restore',
  menu: 'translate:menu',
  setAgent: 'translate:set-agent'
} as const
