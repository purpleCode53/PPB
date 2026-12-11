/**
 * Message formatting for the UI strings (src/shared/i18n/locales). A small ICU-like subset:
 *
 *   {name}                                   the parameter as text (numbers grouped for the language)
 *   {count, plural, one {# file} other {# files}}   picks a branch with Intl.PluralRules; `#` is the number
 *
 * Branches may hold `{name}` placeholders of their own. Text in single quotes is not special-cased:
 * locale strings never need literal braces.
 */

export type MessageParams = Record<string, string | number | undefined | null>

/** Splits `text` at the top-level `{...}` groups. */
function tokenize(text: string): (string | { arg: string })[] {
  const out: (string | { arg: string })[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '{') {
      if (depth === 0) {
        if (i > start) out.push(text.slice(start, i))
        start = i + 1
      }
      depth++
    } else if (c === '}' && depth > 0) {
      depth--
      if (depth === 0) {
        out.push({ arg: text.slice(start, i) })
        start = i + 1
      }
    }
  }
  if (start < text.length) out.push(depth > 0 ? `{${text.slice(start)}` : text.slice(start))
  return out
}

/** `one {…} other {…}` → { one: '…', other: '…' }. */
function pluralBranches(body: string): Record<string, string> {
  const branches: Record<string, string> = {}
  const re = /\s*(=\d+|[a-z]+)\s*\{/gy
  let pos = 0
  while (pos < body.length) {
    re.lastIndex = pos
    const m = re.exec(body)
    if (!m) break
    let depth = 1
    let i = re.lastIndex
    for (; i < body.length && depth > 0; i++) {
      if (body[i] === '{') depth++
      else if (body[i] === '}') depth--
    }
    branches[m[1]] = body.slice(re.lastIndex, i - 1)
    pos = i
  }
  return branches
}

const pluralRules = new Map<string, Intl.PluralRules>()
const numberFormats = new Map<string, Intl.NumberFormat>()

function rulesFor(lang: string): Intl.PluralRules {
  let rules = pluralRules.get(lang)
  if (!rules) pluralRules.set(lang, (rules = new Intl.PluralRules(lang)))
  return rules
}

export function formatNumber(lang: string, n: number): string {
  let format = numberFormats.get(lang)
  if (!format) numberFormats.set(lang, (format = new Intl.NumberFormat(lang)))
  return format.format(n)
}

function valueText(lang: string, value: MessageParams[string]): string {
  if (typeof value === 'number') return formatNumber(lang, value)
  return value == null ? '' : String(value)
}

/** Fills `template` with `params` for language `lang`. Unknown placeholders are left as written. */
export function formatMessage(lang: string, template: string, params?: MessageParams): string {
  if (!template.includes('{')) return template
  return tokenize(template)
    .map((part) => {
      if (typeof part === 'string') return part
      const comma = part.arg.indexOf(',')
      const name = (comma < 0 ? part.arg : part.arg.slice(0, comma)).trim()
      if (!params || !(name in params)) return `{${part.arg}}`
      const value = params[name]
      if (comma < 0) return valueText(lang, value)
      const rest = part.arg.slice(comma + 1)
      const second = rest.indexOf(',')
      const kind = rest.slice(0, second).trim()
      if (kind !== 'plural' || second < 0) return valueText(lang, value)
      const n = Number(value)
      const branches = pluralBranches(rest.slice(second + 1))
      const branch = branches[`=${n}`] ?? branches[rulesFor(lang).select(n)] ?? branches.other ?? ''
      return formatMessage(lang, branch.replace(/#/g, formatNumber(lang, n)), params)
    })
    .join('')
}

/** Placeholder names a template uses (for the locale checks in test/i18n). */
export function placeholders(template: string): string[] {
  const names = new Set<string>()
  for (const part of tokenize(template)) {
    if (typeof part === 'string') continue
    const comma = part.arg.indexOf(',')
    names.add((comma < 0 ? part.arg : part.arg.slice(0, comma)).trim())
    if (comma >= 0) {
      const rest = part.arg.slice(comma + 1)
      const second = rest.indexOf(',')
      if (second >= 0) {
        for (const branch of Object.values(pluralBranches(rest.slice(second + 1)))) {
          for (const inner of placeholders(branch)) names.add(inner)
        }
      }
    }
  }
  return [...names].sort()
}

// ---- dates, times and sizes, for the language's conventions ----

/**
 * 1536 → "1.5 KB": binary units with the symbols Finder and Chrome show in every language, and the
 * number written for the language (Intl). Intl's own unit names differ per language ("kB", "킬로바이트").
 */
export function formatBytes(lang: string, n: number): string {
  if (!Number.isFinite(n) || n < 0) return ''
  if (n < 1024) return `${new Intl.NumberFormat(lang, { useGrouping: false }).format(n)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  const digits = v >= 100 ? 0 : 1
  const number = new Intl.NumberFormat(lang, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false })
  return `${number.format(v)} ${units[i]}`
}

/** "Today" / "Yesterday" style names for a day relative to now, or null past yesterday. */
export function relativeDay(lang: string, daysAgo: number): string | null {
  if (daysAgo !== 0 && daysAgo !== 1) return null
  const text = new Intl.RelativeTimeFormat(lang, { numeric: 'auto' }).format(-daysAgo, 'day')
  return text.charAt(0).toLocaleUpperCase(lang) + text.slice(1)
}
