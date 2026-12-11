/**
 * Light, local language detection for the 번역 button: the page's `<html lang>` plus a sample of
 * its visible text. No AI call; it only has to tell "already in the target language" from "not".
 */

/** Fewer letters than this and the page counts as empty (no button). */
const MIN_LETTERS = 20

/** Common short words, to tell Latin-script languages apart when `<html lang>` doesn't say. */
const STOPWORDS: Record<string, string[]> = {
  en: ['the', 'and', 'of', 'to', 'is', 'in', 'that', 'it', 'for', 'with', 'you', 'this', 'are', 'on', 'was'],
  es: ['el', 'la', 'de', 'que', 'y', 'los', 'las', 'en', 'un', 'una', 'por', 'con', 'para', 'es', 'del'],
  fr: ['le', 'la', 'les', 'de', 'et', 'des', 'est', 'un', 'une', 'du', 'que', 'pour', 'dans', 'pas', 'sur'],
  de: ['der', 'die', 'das', 'und', 'ist', 'nicht', 'ein', 'eine', 'zu', 'den', 'mit', 'von', 'auf', 'für', 'sich'],
  pt: ['o', 'a', 'de', 'que', 'e', 'do', 'da', 'em', 'um', 'uma', 'para', 'com', 'não', 'os', 'as'],
  it: ['il', 'di', 'che', 'e', 'la', 'per', 'un', 'una', 'non', 'sono', 'del', 'della', 'con', 'gli', 'le']
}

/** `zh-Hant-TW` → `zh`, `EN_us` → `en`; '' when unusable. */
export function baseLang(tag: string | undefined | null): string {
  const m = /^\s*([a-z]{2,3})(?:[-_]|$)/i.exec(tag ?? '')
  return m ? m[1].toLowerCase() : ''
}

/**
 * The page's language as a base tag (`ko`, `en`, `ja`, `zh`, ...), or null when there is too
 * little text to say. The text decides the script; `<html lang>` breaks ties within it (many sites
 * leave `lang="en"` from a template, so it never overrides what the text clearly is).
 */
export function detectLanguage(sample: string, htmlLang?: string): string | null {
  let hangul = 0
  let kana = 0
  let han = 0
  let cyrillic = 0
  let latin = 0
  let other = 0
  for (const ch of sample) {
    const c = ch.codePointAt(0) ?? 0
    if ((c >= 0xac00 && c <= 0xd7a3) || (c >= 0x1100 && c <= 0x11ff) || (c >= 0x3130 && c <= 0x318f)) hangul++
    else if ((c >= 0x3040 && c <= 0x30ff) || (c >= 0x31f0 && c <= 0x31ff)) kana++
    else if ((c >= 0x4e00 && c <= 0x9fff) || (c >= 0x3400 && c <= 0x4dbf)) han++
    else if (c >= 0x0400 && c <= 0x04ff) cyrillic++
    else if (/\p{Script=Latin}/u.test(ch)) latin++
    else if (/\p{L}/u.test(ch)) other++
  }
  const letters = hangul + kana + han + cyrillic + latin + other
  if (letters < MIN_LETTERS) return null
  const declared = baseLang(htmlLang)
  const share = (n: number): number => n / letters

  if (share(hangul) >= 0.3) return 'ko'
  // Japanese mixes kana into kanji; Chinese has none.
  if (share(kana) >= 0.08 || (kana > 0 && share(kana + han) >= 0.3 && declared === 'ja')) return 'ja'
  if (share(han) >= 0.3) return 'zh'
  if (share(cyrillic) >= 0.3) return declared && declared !== 'en' ? declared : 'ru'
  if (share(latin) >= 0.5) {
    const guess = latinLanguage(sample)
    // Trust the declared language when it is a Latin-script one and the words don't clearly disagree.
    if (declared && LATIN_LANGS.has(declared) && (!guess || guess.score < 0.08 || guess.lang === declared)) return declared
    return guess?.lang ?? (declared || 'en')
  }
  if (other > 0 && share(other) >= 0.3) return declared || 'und'
  return declared || null
}

const LATIN_LANGS = new Set(['en', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'sv', 'da', 'no', 'nb', 'fi', 'pl', 'cs', 'tr', 'id', 'vi', 'ro', 'hu'])

/** The stopword language that covers most words, with the share of words it covers. */
function latinLanguage(sample: string): { lang: string; score: number } | null {
  const words = sample.toLowerCase().match(/\p{L}+/gu) ?? []
  if (words.length < 5) return null
  let best: { lang: string; score: number } | null = null
  for (const [lang, list] of Object.entries(STOPWORDS)) {
    const set = new Set(list)
    let hits = 0
    for (const w of words) if (set.has(w)) hits++
    const score = hits / words.length
    if (!best || score > best.score) best = { lang, score }
  }
  return best && best.score >= 0.04 ? best : null
}
