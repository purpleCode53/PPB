// npm run build && node test/i18n/e2e.mjs [artifact-directory]
//
// UI language end to end, in the built app:
//  1. first run follows the system language: --lang ko-KR → Korean, en-US / en-GB → English,
//     ja-JP / fr-FR (no locale file) → English; without --lang, the first of the OS's preferred
//     languages that PPB has (the list is faked in the main process: [ja, ko, en] → Korean)
//  2. View › Language switches every window and the native menu at once, and is saved
//  3. the choice survives a restart (even when the system language says otherwise)
//  4. English screens: toolbar, tabs, bookmarks, AI panel, confirm card (a real safety check),
//     history, downloads, password manager, theme, new tab, incognito, error page, tab overview
//  5. no text overflows its button / tab / dialog in English (wide and narrow windows)
//  6. what the agent is told stays Korean in English UI (the refusal of a confirm card)
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { fakeCliEnv } from '../fakeCli.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const work = mkdtempSync(join(tmpdir(), 'ppb-i18n-'))
const shots = process.argv[2] ? resolve(process.argv[2]) : join(work, 'shots')
mkdirSync(shots, { recursive: true })

// A fake Claude CLI: answers every question; "RUN SCRIPT" asks PPB to approve a page script first
// (the real can_use_tool path, so the confirm card shows a real risk) and logs PPB's answer.
const agentLog = join(work, 'agent-log.jsonl')
const fakeClaude = join(work, 'claude')
writeFileSync(
  fakeClaude,
  `#!/usr/bin/env node
const fs = require('fs')
const rl = require('readline').createInterface({ input: process.stdin })
const out = (m) => process.stdout.write(JSON.stringify(m) + '\\n')
let waiting = null
rl.on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  fs.appendFileSync(${JSON.stringify(agentLog)}, line + '\\n')
  if (msg.type === 'control_response') { const w = waiting; waiting = null; w && w(msg); return }
  if (msg.type !== 'user') return
  const text = JSON.stringify(msg.message)
  const answer = (t) => {
    out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: t } } })
    out({ type: 'result', subtype: 'success' })
  }
  if (text.includes('RUN SCRIPT')) {
    waiting = (r) => answer('Script answer: ' + (r.response && r.response.response && r.response.response.behavior))
    out({ type: 'control_request', request_id: 'r1', request: { subtype: 'can_use_tool', tool_name: 'mcp__browser__browser_evaluate', input: { function: '() => document.title', element: 'Search box' } } })
  } else answer('This is a summary of the page in English.')
})
`,
  { mode: 0o755 }
)

const server = createServer((req, res) => {
  if (req.url === '/file.zip') {
    res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="report-2026.zip"' })
    res.end(Buffer.alloc(1536 * 1024, 1))
    return
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  if (req.url === '/ja') {
    res.end(`<!doctype html><html lang="ja"><title>日本語のページ</title><body><p>${'これは翻訳ボタンを確認するための日本語の文章です。'.repeat(20)}</p></body></html>`)
    return
  }
  res.end('<!doctype html><html lang="en"><title>Fixture article</title><body><h1>Fixture article</h1><p>Plain English page.</p></body></html>')
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`

const results = []
function pass(label, detail = '') {
  results.push(label)
  console.log(`PASS ${label}${detail ? `  — ${detail}` : ''}`)
}

// Loaded with -r before PPB's main script: replaces the OS's preferred languages with
// PPB_TEST_PREFERRED_LANGUAGES (a JSON array), so the first-run match can be checked on any machine.
const fakePreferred = join(work, 'fake-preferred-languages.cjs')
writeFileSync(
  fakePreferred,
  `const { app } = require('electron')
const list = JSON.parse(process.env.PPB_TEST_PREFERRED_LANGUAGES)
app.getPreferredSystemLanguages = () => list
`
)

/** `systemLang`: a --lang value, or `{ preferred: [...] }` for no --lang and a faked OS list. */
async function launch(profile, systemLang, env = {}) {
  const e = { ...process.env }
  delete e.ELECTRON_RENDERER_URL
  delete e.PPB_LANGUAGE
  Object.assign(e, fakeCliEnv({ claude: fakeClaude }), env)
  const langArgs = typeof systemLang === 'string' ? [`--lang=${systemLang}`] : []
  const requireArgs = typeof systemLang === 'string' ? [] : ['-r', fakePreferred]
  if (typeof systemLang !== 'string') e.PPB_TEST_PREFERRED_LANGUAGES = JSON.stringify(systemLang.preferred)
  const app = await electron.launch({
    executablePath: electronPath,
    args: [...requireArgs, root, ...langArgs, `--user-data-dir=${profile}`],
    cwd: root,
    env: e
  })
  const ui = await app.firstWindow()
  ui.setDefaultTimeout(8000)
  await ui.waitForSelector('.toolbar')
  await app.evaluate(({ session }, dir) => {
    session.defaultSession.on('will-download', (_event, item) => item.setSavePath(`${dir}/${item.getFilename()}`))
  }, work)
  return { app, ui }
}

const uiLang = (ui) => ui.evaluate(() => document.documentElement.lang)
const menuLabels = (app) => app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.map((i) => i.label))

/** Clicks a native app-menu item by its labels, e.g. ['View', 'Language', 'English']. */
async function clickMenu(app, path) {
  const ok = await app.evaluate(({ Menu, BrowserWindow }, path) => {
    let items = Menu.getApplicationMenu().items
    let item
    for (const label of path) {
      item = items.find((i) => i.label === label)
      if (!item) return false
      items = item.submenu?.items ?? []
    }
    item.click(undefined, BrowserWindow.getAllWindows().find((w) => w.isFocused()) ?? BrowserWindow.getAllWindows()[0])
    return true
  }, path)
  assert.ok(ok, `menu item ${path.join(' › ')}`)
}

async function until(check, label, ms = 8000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  assert.fail(label)
}

/** Visible controls whose text doesn't fit (clipped or spilling out of the box or its panel). */
function overflowScript() {
  const panels = '.toolbar, .tabbar, .bookmarks-bar, .sidebar, .pw-dialog, .theme-dialog, .confirm-card, .capture-dialog, .overview, .model-dialog, .model-select, .password-bar, .load-error, .cmd-manager, .tab-picker'
  const out = []
  const els = document.querySelectorAll(
    'button, [role=tab], .tab, label, h1, h2, h3, dt, dd, .turn-status, .context-chip, .confirm-badge, .translate, .usage-bar span, .pw-row span, .dl-row span, .history-day-header, .theme-row, footer, .hint'
  )
  for (const el of els) {
    const r = el.getBoundingClientRect()
    if (!r.width || !r.height || getComputedStyle(el).visibility === 'hidden') continue
    const cs = getComputedStyle(el)
    const ellipsis = cs.textOverflow === 'ellipsis' || el.querySelector('*') && [...el.querySelectorAll('*')].some((c) => getComputedStyle(c).textOverflow === 'ellipsis')
    const name = `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${(el.textContent || '').trim().slice(0, 40)}"`
    if (!ellipsis && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 0) out.push(`clipped ${name} (${el.scrollWidth}>${el.clientWidth})`)
    const panel = el.closest(panels)
    if (panel && panel !== el) {
      const p = panel.getBoundingClientRect()
      const scrollable = panel.scrollWidth > panel.clientWidth
      if (!scrollable && (r.right > p.right + 1 || r.left < p.left - 1)) out.push(`outside ${name} of ${panel.className}`)
    }
    if (r.right > innerWidth + 1) out.push(`off-screen ${name}`)
    // A one-line control that wrapped: buttons and tabs in bars should stay on one line.
    if ((el.tagName === 'BUTTON' || el.getAttribute('role') === 'tab') && el.closest('.toolbar, .tabbar, .sidebar > header, .agent-tabs, .confirm-actions, .dl-header-actions')) {
      const line = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.3
      if (el.clientHeight > line * 1.8 + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom)) out.push(`wrapped ${name}`)
    }
  }
  return [...new Set(out)]
}

const overflow = (ui) => ui.evaluate(overflowScript)

async function shot(ui, name) {
  await ui.waitForTimeout(150)
  await ui.screenshot({ path: join(shots, `${name}.png`) })
}

/** The active tab's page (a native view, not in the UI screenshot) as a PNG. */
async function pageShot(app, name, windowIndex = 0) {
  const png = await app.evaluate(async ({ BrowserWindow }, i) => {
    const win = BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id)[i]
    const views = win.contentView.children.filter((v) => v.webContents && v.webContents.id !== win.webContents.id)
    const view = views.find((v) => v.getBounds().width > 0) ?? views[views.length - 1]
    return (await view.webContents.capturePage()).toPNG().toString('base64')
  }, windowIndex)
  writeFileSync(join(shots, `${name}.png`), Buffer.from(png, 'base64'))
}

const tabText = (app, windowIndex = 0) =>
  app.evaluate(async ({ BrowserWindow }, i) => {
    const win = BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id)[i]
    const views = win.contentView.children.filter((v) => v.webContents && v.webContents.id !== win.webContents.id)
    const view = views.find((v) => v.getBounds().width > 0) ?? views[views.length - 1]
    return view.webContents.executeJavaScript(
      `({ lang: document.documentElement.lang, title: document.title, text: document.body.innerText, placeholder: document.querySelector('input')?.placeholder ?? '' })`
    )
  }, windowIndex)

// ---- 1. first run follows the system language ----

for (const [system, expected] of [
  ['ko-KR', 'ko'], ['en-US', 'en'], ['en-GB', 'en'], ['ja-JP', 'en'], ['fr-FR', 'en'],
  [{ preferred: ['ja-JP', 'ko-KR', 'en-US'] }, 'ko'],
  [{ preferred: ['en-GB', 'ko-KR'] }, 'en'],
  [{ preferred: ['ja-JP', 'fr-FR'] }, 'en']
]) {
  const name = typeof system === 'string' ? system : `preferred ${system.preferred.join(',')}`
  const profile = join(work, `first-${name.replace(/[^\w-]/g, '_')}`)
  const { app, ui } = await launch(profile, system)
  const locale = await app.evaluate(({ app }) => `${app.getLocale()}; preferred ${app.getPreferredSystemLanguages().join(',')}`)
  await until(async () => (await uiLang(ui)) === expected, `${name}: UI should be ${expected}`)
  const placeholder = await ui.locator('.toolbar input').getAttribute('placeholder')
  const menus = await menuLabels(app)
  const saved = existsSync(join(profile, 'settings.json')) ? JSON.parse(readFileSync(join(profile, 'settings.json'), 'utf8')).language : undefined
  assert.equal(saved, undefined, 'the system language is not written to settings.json')
  assert.equal(placeholder, expected === 'ko' ? '검색어 또는 URL 입력' : 'Search or enter URL')
  assert.equal((await ui.evaluate(() => window.translate.prefs())).target, expected, 'translation follows the UI language')
  pass(`first run, system ${name} (app.getLocale() = ${locale}) → ${expected}`, `${placeholder} · menu ${menus.join('/')}`)
  await app.close()
}

// ---- 2. switching at run time ----

const profile = join(work, 'main')
let { app, ui } = await launch(profile, 'ko-KR')
assert.equal(await uiLang(ui), 'ko')
const koMenus = await menuLabels(app)
await ui.locator('.sidebar textarea').waitFor()
await ui.waitForTimeout(600) // the panel slides in after launch
const koOverflow = await overflow(ui)
await shot(ui, 'ko-main')

await clickMenu(app, ['보기', '언어', 'English'])
await until(async () => (await uiLang(ui)) === 'en', 'UI switches to English')
const enMenus = await menuLabels(app)
assert.ok(enMenus.includes('File') && enMenus.includes('View') && enMenus.includes('History') && !enMenus.includes('파일'), enMenus.join('/'))
assert.equal(await ui.locator('.toolbar input').getAttribute('placeholder'), 'Search or enter URL')
assert.equal(JSON.parse(readFileSync(join(profile, 'settings.json'), 'utf8')).language, 'en')
const radio = await app.evaluate(({ Menu }) => {
  const view = Menu.getApplicationMenu().items.find((i) => i.label === 'View')
  return view.submenu.items.find((i) => i.label === 'Language').submenu.items.map((i) => `${i.label}${i.checked ? '*' : ''}`)
})
assert.deepEqual(radio, ['한국어', 'English*'])
pass('View › Language › English switches the window and the app menu at once, saved to settings.json', `${koMenus.join('/')} → ${enMenus.join('/')}`)

// The new tab page in the open tab follows too.
await until(async () => (await tabText(app)).placeholder === 'Search Google', 'new tab page follows')
const newTab = await tabText(app)
assert.equal(newTab.lang, 'en')
assert.equal(newTab.title, 'New Tab')
await pageShot(app, 'en-newtab')
pass('open new tab page switches without reload', `${newTab.title} · ${newTab.placeholder}`)

// ---- 4. English screens ----

async function openUrl(url) {
  await ui.locator('.toolbar input').fill(url)
  await ui.locator('.toolbar input').press('Enter')
}
await openUrl(`${base}/article`)
await until(async () => (await ui.locator('.tab.active .tab-title').textContent()) === 'Fixture article', 'article loads')
await clickMenu(app, ['Bookmarks', 'Bookmark This Page / Remove Bookmark'])
await ui.locator('.bookmarks-bar, [aria-label="Bookmarks"]').first().waitFor()
await clickMenu(app, ['File', 'New Tab'])
await openUrl(`${base}/ja`)
await until(async () => (await ui.locator('.translate-main').count()) > 0, 'translate offer on a Japanese page')
const translateLabel = await ui.locator('.translate-main').textContent()
const prefs = await ui.evaluate(() => window.translate.prefs())
assert.equal(prefs.target, 'en', 'English UI translates into English by default')
assert.equal(translateLabel, 'Translate')
pass('translation defaults to English in the English UI', `button "${translateLabel}", target ${prefs.target}`)
await clickMenu(app, ['File', 'New Tab'])
await until(async () => (await ui.locator('.tab').count()) >= 3, 'three tabs')
const tabTitles = await ui.locator('.tab .tab-title').allTextContents()
assert.ok(tabTitles.includes('New Tab'), tabTitles.join('/'))

// AI panel: a question and its answer.
await ui.locator('.sidebar textarea').waitFor()
const aiPlaceholder = await ui.locator('.sidebar textarea').getAttribute('placeholder')
assert.equal(aiPlaceholder, 'Ask Claude or give it a task')
await ui.locator('.tab', { hasText: 'Fixture article' }).click()
await ui.locator('.sidebar textarea').fill('Summarize this page')
await ui.locator('.sidebar textarea').press('Enter')
await ui.getByText('This is a summary of the page in English.').waitFor()
await shot(ui, 'en-main-ai-panel')
assert.equal(await ui.locator('[title="Show all tabs (⇧⌘\\\\)"]').count(), 1, 'the shortcut in the tooltip keeps its backslash')
pass('toolbar, tabs, bookmarks bar and AI panel in English', `tabs: ${tabTitles.join(' / ')} · AI: "${aiPlaceholder}"`)
const mainOverflow = await overflow(ui)

// Confirm card from a real safety check (a page script the fake agent asks to run).
await ui.locator('.sidebar textarea').fill('RUN SCRIPT on this page')
await ui.locator('.sidebar textarea').press('Enter')
const card = ui.locator('.confirm-card')
await card.waitFor()
const cardText = await card.innerText()
assert.match(cardText, /Running a page script|Script/)
assert.match(cardText, /Run a script on the page · “Search box”/)
assert.match(cardText, /A script can submit forms/)
assert.match(cardText, /Allow/)
assert.doesNotMatch(cardText, /[가-힣]/)
await shot(ui, 'en-confirm-card')
const cardOverflow = await overflow(ui)
await card.getByRole('button', { name: 'Deny…' }).click()
await card.getByPlaceholder('Reason (optional, sent to the agent)').fill('not now')
await card.getByRole('button', { name: 'Deny', exact: true }).click()
await ui.getByText('Script answer: deny').waitFor()
const denial = readFileSync(agentLog, 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l))
  .find((m) => m.type === 'control_response')
const denialMessage = denial.response.response.message
assert.match(denialMessage, /The user declined this action in PPB \(스크립트 실행\)\. Reason from the user: not now/)
pass('confirm card in English from a real safety check; the agent is still told in Korean', `agent got: ${denialMessage.slice(0, 80)}…`)

// Error page.
await clickMenu(app, ['File', 'New Tab'])
await openUrl('http://127.0.0.1:9/')
await ui.locator('.load-error').waitFor()
const errorText = await ui.locator('.load-error').innerText()
assert.match(errorText, /The site refused to connect|This page can’t be opened|The site can’t be reached/)
assert.match(errorText, /Retry/)
await shot(ui, 'en-error-page')
pass('error page in English', errorText.split('\n')[0])

// History, downloads, password manager, theme, tab overview.
await clickMenu(app, ['History', 'Show Full History'])
await ui.locator('.history-dialog').waitFor()
const historyText = await ui.locator('.history-dialog').innerText()
assert.match(historyText, /Today – /)
assert.match(historyText, /Clear All History/)
await shot(ui, 'en-history')
const historyOverflow = await overflow(ui)
pass('history in English, with Intl day groups', historyText.split('\n').find((l) => l.startsWith('Today')))
await ui.keyboard.press('Escape')
await ui.locator('.history-dialog').waitFor({ state: 'detached' }).catch(async () => ui.locator('.history-dialog .pw-close').click())

await ui.locator('.tab', { hasText: 'Fixture article' }).click()
await app.evaluate(({ session }, url) => session.defaultSession.downloadURL(url), `${base}/file.zip`)
await until(async () => existsSync(join(work, 'report-2026.zip')), 'download finishes', 10000)
await clickMenu(app, ['View', 'Downloads'])
await ui.locator('.dl-dialog').waitFor()
await until(async () => /1\.5 MB/.test(await ui.locator('.dl-dialog').innerText()), 'download listed with its size')
const downloadsText = await ui.locator('.dl-dialog').innerText()
assert.match(downloadsText, /Show in Folder/)
assert.match(downloadsText, /Clear List/)
await shot(ui, 'en-downloads')
const downloadsOverflow = await overflow(ui)
pass('downloads in English, size via Intl', downloadsText.split('\n').find((l) => /MB/.test(l)))
await ui.locator('.dl-dialog .pw-close').first().click()
await ui.locator('.dl-dialog').waitFor({ state: 'detached' })

await clickMenu(app, ['Edit', 'Password Manager...'])
await ui.locator('.pw-dialog:not(.dl-dialog):not(.history-dialog)').waitFor()
const pwText = await ui.locator('.pw-dialog:not(.dl-dialog):not(.history-dialog)').innerText()
assert.match(pwText, /Password Manager/)
await shot(ui, 'en-password-manager')
const pwOverflow = await overflow(ui)
pass('password manager in English', pwText.split('\n').slice(0, 3).join(' | '))
await ui.locator('.pw-dialog:not(.dl-dialog):not(.history-dialog) .pw-close').click()

await clickMenu(app, ['View', 'Theme…'])
await ui.locator('.theme-dialog').waitFor()
const themeText = await ui.locator('.theme-dialog').innerText()
assert.match(themeText, /Base theme/)
assert.match(themeText, /Tab bar background/)
await shot(ui, 'en-theme')
const themeOverflow = await overflow(ui)
pass('theme dialog in English', themeText.split('\n').slice(0, 4).join(' | '))
await ui.locator('.theme-dialog header button').click()

await clickMenu(app, ['View', 'AI Models…'])
await ui.locator('.model-dialog[open]').waitFor()
const modelText = await ui.locator('.model-dialog').innerText()
assert.match(modelText, /AI Models/)
assert.match(modelText, /The model each agent uses/)
assert.match(modelText, /Default \(CLI default model\)/)
assert.doesNotMatch(modelText, /[가-힣]/)
await shot(ui, 'en-ai-models')
const modelOverflow = await overflow(ui)
await ui.keyboard.press('Escape')
await ui.locator('.model-dialog[open]').waitFor({ state: 'detached' }).catch(() => ui.locator('.model-dialog[open]').waitFor({ state: 'hidden' }))
const picker = ui.locator('.sidebar .model-select').first()
assert.match(await picker.getAttribute('title'), /^Claude model: Default \(click to change\) · Applies from the next message$/)
pass('AI model dialog and panel picker in English', modelText.split('\n').slice(0, 2).join(' | '))

await clickMenu(app, ['Tab', 'Show All Tabs'])
await ui.locator('.overview').waitFor()
await shot(ui, 'en-tab-overview')
assert.match(await ui.locator('.overview-header').innerText(), /\d+ tabs/)
pass('tab overview in English (plural)', await ui.locator('.overview-header').innerText())
await ui.keyboard.press('Escape')

// Slash commands: the starter list follows the language until the user saves one.
await ui.locator('.sidebar textarea').fill('/')
await ui.locator('.slash-menu').waitFor()
const slash = await ui.locator('.slash-menu').innerText()
assert.match(slash, /summary/)
await shot(ui, 'en-slash-commands')
pass('saved / commands menu in English', slash.split('\n').slice(0, 2).join(' | '))
await ui.locator('.sidebar textarea').fill('')

// Incognito window and its notice page.
await clickMenu(app, ['File', 'New Incognito Window'])
const uiWindows = () => app.windows().filter((w) => w !== ui && w.url().endsWith('/renderer/index.html'))
await until(async () => uiWindows().length >= 1, 'incognito window')
const incognitoUi = uiWindows()[0]
await incognitoUi.waitForSelector('.toolbar')
await until(async () => (await tabText(app, 1)).title === 'You’re incognito', 'incognito page in English')
const incognitoPage = await tabText(app, 1)
assert.match(incognitoPage.text, /aren’t saved by PPB/)
assert.equal(await incognitoUi.locator('.incognito-badge').textContent(), 'Incognito')
await pageShot(app, 'en-incognito-page', 1)
await incognitoUi.screenshot({ path: join(shots, 'en-incognito-window.png') })
pass('incognito window and notice page in English', incognitoPage.title)
await incognitoUi.close()

// ---- 5. overflow ----

const wide = [...mainOverflow, ...cardOverflow, ...historyOverflow, ...downloadsOverflow, ...pwOverflow, ...themeOverflow, ...modelOverflow]
await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(820, 700))
await ui.waitForTimeout(400)
await shot(ui, 'en-narrow-820')
const narrow = await overflow(ui)
console.log(`overflow (ko, wide, before switching): ${koOverflow.length ? koOverflow.join('; ') : 'none'}`)
console.log(`overflow (en, wide): ${wide.length ? [...new Set(wide)].join('; ') : 'none'}`)
console.log(`overflow (en, 820px): ${narrow.length ? narrow.join('; ') : 'none'}`)
assert.deepEqual([...new Set(wide)], [], 'English text fits at the default size')
assert.deepEqual(narrow, [], 'English text fits at 820px')
pass('no clipped, wrapped or spilling text in English (1400px and 820px)')

// ---- 3. restart keeps the choice; back to Korean ----

await app.close()
;({ app, ui } = await launch(profile, 'ko-KR'))
await until(async () => (await uiLang(ui)) === 'en', 'English after restart although the system is Korean')
assert.ok((await menuLabels(app)).includes('File'))
pass('restart keeps English (system language ko-KR)')
await clickMenu(app, ['View', 'Language', '한국어'])
await until(async () => (await uiLang(ui)) === 'ko', 'back to Korean')
assert.ok((await menuLabels(app)).includes('파일'))
assert.equal(await ui.locator('.toolbar input').getAttribute('placeholder'), '검색어 또는 URL 입력')
assert.equal(await ui.locator('[title="모든 탭 보기 (⇧⌘\\\\)"]').count(), 1, 'the shortcut in the tooltip keeps its backslash')
await shot(ui, 'ko-after-switch-back')
pass('switching back to 한국어 restores the Korean UI and menu')
await app.close()

// ---- 4. a valid PPB_LANGUAGE locks the choice; an invalid one is ignored ----

const languageMenu = (app) => app.evaluate(({ Menu }) => {
  const view = Menu.getApplicationMenu().items.find((i) => i.submenu?.items.some((s) => s.submenu?.items.some((l) => l.type === 'radio' && (l.label === 'English' || l.label === '한국어'))))
  const language = view.submenu.items.find((s) => s.submenu?.items.some((l) => l.label === 'English'))
  return { path: [view.label, language.label], items: language.submenu.items.map((i) => ({ label: i.label, type: i.type, enabled: i.enabled, checked: i.checked })) }
})
const savedLanguage = () => JSON.parse(readFileSync(join(profile, 'settings.json'), 'utf8')).language

assert.equal(savedLanguage(), 'ko')
;({ app, ui } = await launch(profile, 'ko-KR', { PPB_LANGUAGE: 'en' }))
await until(async () => (await uiLang(ui)) === 'en', 'PPB_LANGUAGE=en wins over the saved 한국어')
let menu = await languageMenu(app)
const radios = menu.items.filter((i) => i.type === 'radio')
assert.ok(radios.length >= 2 && radios.every((i) => !i.enabled), `language items disabled: ${JSON.stringify(menu.items)}`)
const notice = menu.items.find((i) => i.type === 'normal' && !i.enabled)
assert.ok(notice?.label.includes('PPB_LANGUAGE'), `lock notice: ${JSON.stringify(menu.items)}`)
// Electron runs a click handler even for a disabled item, so this also checks the guard in setLanguage.
await clickMenu(app, [...menu.path, '한국어'])
const state = await ui.evaluate(() => window.browser.i18n.get())
assert.deepEqual({ language: state.language, lockedByEnv: state.lockedByEnv }, { language: 'en', lockedByEnv: true })
const refused = await ui.evaluate(() => window.browser.i18n.set('ko').then(() => 'accepted', (error) => String(error?.message ?? error)))
assert.match(refused, /PPB_LANGUAGE/, `i18n:set is refused: ${refused}`)
await new Promise((r) => setTimeout(r, 300))
assert.equal(await uiLang(ui), 'en')
assert.ok((await menuLabels(app)).includes('File'))
assert.equal(savedLanguage(), 'ko', 'settings.json keeps the saved choice')
await shot(ui, 'en-locked-by-env')
pass('PPB_LANGUAGE=en locks View › Language with a notice; menu click and i18n:set are refused; settings.json unchanged', notice.label)
await app.close()

;({ app, ui } = await launch(profile, 'en-US', { PPB_LANGUAGE: 'xx' }))
await until(async () => (await uiLang(ui)) === 'ko', 'an invalid PPB_LANGUAGE is ignored (saved 한국어)')
menu = await languageMenu(app)
assert.ok(menu.items.every((i) => i.type !== 'radio' || i.enabled) && menu.items.every((i) => i.type === 'radio'), JSON.stringify(menu.items))
assert.equal((await ui.evaluate(() => window.browser.i18n.get())).lockedByEnv, false)
pass('an invalid PPB_LANGUAGE (xx) is ignored and does not lock the menu')
await app.close()
server.close()

console.log(`\n${results.length} checks passed. Screenshots: ${shots}`)
