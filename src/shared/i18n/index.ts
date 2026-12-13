/// <reference types="vite/client" />
/**
 * UI languages, shared by the main process, the preloads and the UI.
 *
 * Each language is one file in ./locales exporting `{ code, name, messages }`; the files are picked
 * up here at build time, so adding a language is adding a file. ko.ts is the reference: its keys
 * are the message keys, and a key missing elsewhere falls back to Korean.
 *
 * To add a language: copy en.ts to ./locales/<code>.ts (a BCP 47 code such as `ja` or `zh-TW`), set
 * `code` and `name` (in that language) and translate every message, then run `npm run check:i18n`.
 * Nothing else changes: the system-language match on first run (languageForLocales), the
 * View › Language menu, and the checks on settings.json, IPC and PPB_LANGUAGE (isLanguage) all
 * read this list.
 * `npm run check:i18n` (test/i18n/check.mjs) compares the files' keys and placeholders.
 *
 * Only what people read goes through here. Prompts and safety instructions sent to the AI stay as
 * they are in the code (src/main/ai/prompts.ts, src/main/safety) whatever the UI language.
 */
import ko from './locales/ko'
import { formatMessage, type MessageParams } from './format'
import { matchLanguage } from './locale'

export * from './format'
export * from './ipc'

export type MessageKey = keyof typeof ko.messages
export type Messages = Record<MessageKey, string>

export interface LocaleDefinition {
  /** BCP 47 code, also used for Intl formatting. */
  code: string
  /** The language's name in itself, for the language picker. */
  name: string
  messages: Messages
}

/** A language code from ./locales, e.g. `ko`, `en`. */
export type Language = string

export const FALLBACK_LANGUAGE: Language = 'ko'
/** What a system language without its own file gets. */
export const DEFAULT_FOREIGN_LANGUAGE: Language = 'en'

const modules = import.meta.glob<{ default: LocaleDefinition }>('./locales/*.ts', { eager: true })
const locales = new Map<Language, LocaleDefinition>()
for (const module of Object.values(modules)) locales.set(module.default.code, module.default)

/** The languages for the picker: Korean first, then by code. */
export const LANGUAGES: { code: Language; name: string }[] = [...locales.values()]
  .sort((a, b) => (a.code === FALLBACK_LANGUAGE ? -1 : b.code === FALLBACK_LANGUAGE ? 1 : a.code.localeCompare(b.code)))
  .map(({ code, name }) => ({ code, name }))

/** Allow-list check for values from settings.json and IPC. */
export function isLanguage(value: unknown): value is Language {
  return typeof value === 'string' && locales.has(value)
}

/**
 * The UI language for the system's locales, most preferred first (e.g. `['ja-JP', 'ko-KR']` → `ko`):
 * the first that matches a language in ./locales by code or language subtag, else English.
 */
export function languageForLocales(systemLocales: readonly (string | null | undefined)[]): Language {
  return matchLanguage(systemLocales, [...locales.keys()], DEFAULT_FOREIGN_LANGUAGE)
}

/** The message for `key` in `lang`, falling back to Korean, then to the key itself. */
export function translate(lang: Language, key: MessageKey, params?: MessageParams): string {
  const template = locales.get(lang)?.messages[key] ?? ko.messages[key]
  if (template === undefined) {
    if (import.meta.env?.DEV) console.warn(`[i18n] missing message: ${key}`)
    return key
  }
  return formatMessage(lang, template, params)
}

/**
 * A message kept as its key and parameters, so it can be put into words more than once: the safety
 * checks describe a risky action to the agent in Korean (as before) and to the user in the UI language.
 * Parameters may be messages themselves.
 */
export interface LocalText {
  key: MessageKey
  params?: Record<string, string | number | LocalText | undefined>
}

export const text = (key: MessageKey, params?: LocalText['params']): LocalText => ({ key, params })

export function resolveText(lang: Language, value: LocalText | string): string {
  if (typeof value === 'string') return value
  const params: MessageParams = {}
  for (const [name, param] of Object.entries(value.params ?? {})) {
    params[name] = param && typeof param === 'object' ? resolveText(lang, param) : param
  }
  return translate(lang, value.key, params)
}

export type Translate = (key: MessageKey, params?: MessageParams) => string

export function translator(lang: Language): Translate {
  return (key, params) => translate(lang, key, params)
}
