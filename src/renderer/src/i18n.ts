import { useSyncExternalStore } from 'react'
import {
  FALLBACK_LANGUAGE,
  formatBytes as formatBytesIn,
  relativeDay as relativeDayIn,
  translate,
  type Language,
  type MessageKey,
  type MessageParams,
  type Translate
} from '@shared/i18n'

/**
 * The UI language in the browser window. Set before the first render (main.tsx) and whenever the
 * user switches language (View › Language, the theme dialog); components that call `useT()` re-render.
 */
let language: Language = FALLBACK_LANGUAGE
let chosen = false
const listeners = new Set<() => void>()

function apply(next: Language, isChosen: boolean): void {
  chosen = isChosen
  if (next === language) return
  language = next
  document.documentElement.lang = next
  for (const listener of listeners) listener()
}

/** Loads the language from the main process and follows its changes. Call once before rendering. */
export async function initI18n(): Promise<void> {
  try {
    const state = await window.browser.i18n.get()
    apply(state.language, state.chosen)
  } catch {
    // Keep the fallback language.
  }
  document.documentElement.lang = language
  window.browser.i18n.onChange((state) => apply(state.language, state.chosen))
}

export function getLanguage(): Language {
  return language
}

export function isLanguageChosen(): boolean {
  return chosen
}

/** A message in the current language. Outside components, or inside ones that called `useT()`. */
export function t(key: MessageKey, params?: MessageParams): string {
  return translate(language, key, params)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The current language; the component re-renders when it changes. */
export function useLanguage(): Language {
  return useSyncExternalStore(subscribe, getLanguage)
}

const translators = new Map<Language, Translate>()

/** `t` for a component: re-renders it when the language changes. */
export function useT(): Translate {
  const lang = useLanguage()
  let bound = translators.get(lang)
  if (!bound) translators.set(lang, (bound = (key, params) => translate(lang, key, params)))
  return bound
}

export const formatBytes = (n: number): string => formatBytesIn(language, n)
export const relativeDay = (daysAgo: number): string | null => relativeDayIn(language, daysAgo)
