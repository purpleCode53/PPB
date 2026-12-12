// npm run check:i18n  (node --test test/i18n/i18n.test.mjs)
//
// Checks the UI message files in src/shared/i18n/locales without building the app:
//  - every language has exactly the keys of ko.ts (the reference) and the same placeholders,
//  - every message formats (plural syntax included),
//  - the system-language match on first run uses the language list (src/shared/i18n/locale.ts),
//  - every key the code names (t('…'), text('…'), data-i18n="…") exists,
//  - no Korean text is left hard-coded in UI code (lines told to the agent or matching page text
//    are marked `i18n-ignore`).
// Unused keys are listed as a warning only.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const i18nDir = join(repo, 'src/shared/i18n')
const localesDir = join(i18nDir, 'locales')

/** Loads a self-contained TypeScript module (type-only imports are dropped). */
async function loadTs(file) {
  const source = readFileSync(file, 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: false },
    fileName: file
  })
  return import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)
}

const { formatMessage, placeholders } = await loadTs(join(i18nDir, 'format.ts'))
const locales = new Map()
for (const name of readdirSync(localesDir).filter((f) => f.endsWith('.ts'))) {
  const locale = (await loadTs(join(localesDir, name))).default
  locales.set(locale.code, { ...locale, file: name })
}
const ko = locales.get('ko')
const { matchLanguage } = await loadTs(join(i18nDir, 'locale.ts'))

test('system locales map to a UI language by code, else English', () => {
  const supported = [...locales.keys()]
  const pick = (systemLocales) => matchLanguage(systemLocales, supported, 'en')
  for (const [system, want] of [
    [['ko-KR'], 'ko'], [['ko'], 'ko'], [['ko_KR'], 'ko'],
    [['en-US'], 'en'], [['en-GB'], 'en'], [['en'], 'en'],
    [['ja-JP'], 'en'], [['fr-FR'], 'en'], [[], 'en'], [[''], 'en'], [[null, undefined], 'en'],
    [['ja-JP', 'ko-KR', 'en-US'], 'ko'], [['ja', 'en-GB', 'ko'], 'en'], [['fr-FR', 'de-DE'], 'en']
  ]) {
    assert.equal(pick(system), want, `${JSON.stringify(system)} → ${want}`)
  }
})

test('a language added to the list is matched with no other change', () => {
  // A stand-in for a new ./locales file: only the list of codes grows.
  const supported = [...locales.keys(), 'ja', 'zh-TW', 'zh-CN']
  const pick = (systemLocales) => matchLanguage(systemLocales, supported, 'en')
  assert.equal(pick(['ja-JP']), 'ja')
  assert.equal(pick(['ja-JP', 'ko-KR']), 'ja')
  assert.equal(pick(['fr-FR', 'ja', 'ko']), 'ja')
  assert.equal(pick(['zh-TW']), 'zh-TW', 'an exact code wins over the first with the same language')
  assert.equal(pick(['ko-KR']), 'ko')
  assert.equal(matchLanguage(['ja-JP', 'ko-KR'], [...locales.keys()], 'en'), 'ko', 'without ja.ts, Japanese is skipped')
})

test('ko.ts is the reference language', () => {
  assert.ok(ko, 'src/shared/i18n/locales/ko.ts must export { code: "ko", … }')
  assert.ok(Object.keys(ko.messages).length > 100)
})

for (const [code, locale] of locales) {
  if (code === 'ko') continue
  test(`${code}: same keys as ko`, () => {
    const keys = new Set(Object.keys(locale.messages))
    const missing = Object.keys(ko.messages).filter((k) => !keys.has(k))
    const extra = [...keys].filter((k) => !(k in ko.messages))
    assert.deepEqual({ missing, extra }, { missing: [], extra: [] }, `${locale.file} differs from ko.ts`)
  })
  test(`${code}: same placeholders as ko`, () => {
    const wrong = []
    for (const [key, template] of Object.entries(locale.messages)) {
      if (!(key in ko.messages)) continue
      const want = placeholders(ko.messages[key]).join(',')
      const got = placeholders(template).join(',')
      if (want !== got) wrong.push(`${key}: ko {${want}} / ${code} {${got}}`)
    }
    assert.deepEqual(wrong, [])
  })
  test(`${code}: no empty or untranslated-looking messages`, () => {
    const hangul = /[가-힣]/
    const bad = Object.entries(locale.messages)
      .filter(([, v]) => !v.trim() || (code !== 'ko' && hangul.test(v)))
      .map(([k]) => k)
    assert.deepEqual(bad, [])
  })
}

test('no escape that silently drops a backslash in locale files', () => {
  // '(⇧⌘\)' in a JS string is '(⇧⌘)': a shortcut such as ⇧⌘\ must be written '\\'.
  const found = []
  for (const name of readdirSync(localesDir).filter((f) => f.endsWith('.ts'))) {
    readFileSync(join(localesDir, name), 'utf8').split(/\r?\n/).forEach((line, i) => {
      const stray = line.replace(/\\\\/g, '').match(/\\[^nrtbfv0xu'"`]/)
      if (stray) found.push(`${name}:${i + 1}: ${line.trim()}`)
    })
  }
  assert.deepEqual(found, [], 'Write a literal backslash as \\\\ in locale strings')
})

test('every message formats', () => {
  const broken = []
  for (const [code, locale] of locales) {
    for (const [key, template] of Object.entries(locale.messages)) {
      const params = Object.fromEntries(placeholders(template).map((p) => [p, 2]))
      const out = formatMessage(code, template, params)
      if (/[{}]/.test(out)) broken.push(`${code} ${key}: ${out}`)
    }
  }
  assert.deepEqual(broken, [])
})

test('plural messages pick the right form', () => {
  const en = locales.get('en')
  if (!en) return
  assert.equal(formatMessage('en', en.messages['overview.count'], { count: 1 }), '1 tab')
  assert.equal(formatMessage('en', en.messages['overview.count'], { count: 3 }), '3 tabs')
  assert.equal(formatMessage('ko', ko.messages['overview.count'], { count: 3 }), '탭 3개')
})

test('agent-facing risk text in Korean is unchanged', () => {
  // These sentences reach the agent (src/main/safety/gate.ts forAgent): they must read exactly as before.
  const ko = (key, params) => formatMessage('ko', locales.get('ko').messages[key], params)
  const how = ko('risk.howLink')
  assert.equal(ko('risk.navigateTitle', { site: 'example.com', how }), '처음 가는 사이트(example.com)로 이동 · 링크 클릭')
  assert.equal(
    ko('risk.navigateDataReason'),
    '열려 있는 탭과 질문에 없는 사이트 · 주소에 데이터(쿼리)가 담겨 있어 그 사이트로 정보가 전달됨 — 페이지에 숨은 지시로 다른 사이트에 정보를 보내려는 것일 수 있음'
  )
  const element = ko('risk.elementName', { name: "'구매하기'", what: ko('risk.button') })
  assert.equal(ko('risk.clickTitle', { element }), "'구매하기' 버튼 클릭")
  assert.equal(ko('risk.labelSubmitTitle', { label: "'결제'", how: ko('risk.click') }), "'결제' 제출 (클릭)")
  assert.equal(ko('risk.submitLabelReason', { kind: ko('riskKind.payment') }), '제출 버튼 문구가 결제·구매로 보임')
  assert.equal(ko('risk.postFormTitleLabel', { how: 'Enter', label: "'보내기'" }), "폼 제출 (Enter) · '보내기'")
  assert.equal(ko('risk.localUploadTitle', { count: 2 }), '내 컴퓨터의 파일 2개를 페이지에 올리기')
  assert.equal(ko('risk.scriptTitleElement', { element: '검색창' }), "페이지에서 스크립트 실행 · '검색창'")
  assert.equal(ko('risk.dialogTitleLeave'), "페이지의 나가기 대화상자에서 '확인' 누르기")
})

// ---- the code ----

function sourceFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      if (path !== localesDir) sourceFiles(path, out)
    } else if (/\.(ts|tsx|html)$/.test(name)) out.push(path)
  }
  return out
}
const files = sourceFiles(join(repo, 'src'))
const sources = files.map((file) => ({ file: relative(repo, file), text: readFileSync(file, 'utf8') }))

test('keys named in the code exist', () => {
  const unknown = []
  const call = /\b(?:t|text|translate\(\s*[^,]+,)\(\s*'([a-zA-Z][\w-]*\.[\w.-]+)'|data-i18n(?:-placeholder)?="([^"]+)"/g
  for (const { file, text } of sources) {
    for (const m of text.matchAll(call)) {
      const key = m[1] ?? m[2]
      if (!(key in ko.messages)) unknown.push(`${file}: ${key}`)
    }
  }
  assert.deepEqual(unknown, [])
})

test('no hard-coded Korean in UI code', () => {
  const hangul = /[가-힣]/
  const found = []
  for (const { file, text } of sources) {
    if (file.endsWith('.html')) continue // bundled pages keep Korean defaults next to data-i18n
    const lines = text.split(/\r?\n/)
    let inBlockComment = false
    lines.forEach((line, i) => {
      let code = line
      if (inBlockComment) {
        const end = code.indexOf('*/')
        if (end < 0) return
        code = code.slice(end + 2)
        inBlockComment = false
      }
      code = code.replace(/\/\*.*?\*\//g, '')
      const open = code.indexOf('/*')
      if (open >= 0) {
        inBlockComment = true
        code = code.slice(0, open)
      }
      code = code.replace(/(^|[^:'"`])\/\/.*$/, '$1').replace(/\{\/\*.*?\*\/\}/g, '')
      if (!hangul.test(code)) return
      if (/i18n-ignore/.test(line) || /i18n-ignore/.test(lines[i - 1] ?? '')) return
      found.push(`${file}:${i + 1}: ${line.trim()}`)
    })
  }
  assert.deepEqual(found, [], 'Move these into src/shared/i18n/locales (or mark agent-facing text `// i18n-ignore`)')
})

test('unused keys (warning)', () => {
  const all = sources.map((s) => s.text).join('\n')
  // Keys built at run time from a prefix.
  const dynamic = ['translateLang.', 'riskKind.', 'confirmKind.']
  const unused = Object.keys(ko.messages).filter((k) => !dynamic.some((p) => k.startsWith(p)) && !all.includes(`'${k}'`) && !all.includes(`"${k}"`))
  if (unused.length) console.warn(`[i18n] keys not referenced in src: ${unused.join(', ')}`)
})
