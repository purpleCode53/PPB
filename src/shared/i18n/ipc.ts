/** Language IPC, apart from the message files so the window preload stays small. */

/** What the UI is told about languages (IPC `i18n:get` and `i18n:changed`). */
export interface LanguageState {
  /** A language code from ./locales, e.g. `ko`, `en`. */
  language: string
  /** Set in settings.json; false while PPB follows the system language. */
  chosen: boolean
  /** Pinned by the PPB_LANGUAGE environment variable; the choice can't be changed while it is set. */
  lockedByEnv: boolean
}

export interface I18nApi {
  get(): Promise<LanguageState>
  set(language: string): Promise<void>
  onChange(listener: (state: LanguageState) => void): () => void
}

export const I18N_IPC = {
  get: 'i18n:get',
  set: 'i18n:set',
  changed: 'i18n:changed'
} as const
