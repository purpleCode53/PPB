/**
 * Matching system locales to the UI languages PPB has. Self-contained (no imports) so
 * test/i18n/i18n.test.mjs can load it without building the app.
 */

const normalize = (code: string): string => code.trim().replace(/_/g, '-').toLowerCase()
const primary = (code: string): string => normalize(code).split('-')[0]

/**
 * The UI language for the system's locales, most preferred first (Electron's
 * `app.getPreferredSystemLanguages()`, or `[app.getLocale()]`): for each locale in order, a
 * supported code that equals it (`zh-TW`), else one with the same language subtag (`ko-KR` → `ko`,
 * `en-GB` → `en`). The first locale that matches wins; when none does, `fallback`.
 */
export function matchLanguage(
  systemLocales: readonly (string | null | undefined)[],
  supported: readonly string[],
  fallback: string
): string {
  for (const locale of systemLocales) {
    if (!locale?.trim()) continue
    const exact = supported.find((code) => normalize(code) === normalize(locale))
    if (exact) return exact
    const sameLanguage = supported.find((code) => primary(code) === primary(locale))
    if (sameLanguage) return sameLanguage
  }
  return fallback
}
