// npm run build && node test/ai-models/e2e.mjs [screenshot-directory]
//
// The model picked for each agent reaches the CLI: fake `claude` and `codex` executables log the
// arguments and protocol messages PPB sends them, and report their model lists (Claude's
// `initialize` answer, Codex's `model/list`) from files the test rewrites. Checks the pickers list
// only those models, with their versions; the conversation carries on across a model change;
// invalid, unlisted and refused models; the way back to the default; the AI 모델 dialog; the list
// changing, failing, or signed out; a saved model leaving the list; the setting surviving a
// restart; an incognito window; and screenshots of four docks in both themes.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { fakeCliEnv } from '../fakeCli.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const work = mkdtempSync(join(tmpdir(), 'ppb-ai-models-'))
const shots = process.argv[2] ? resolve(process.argv[2]) : join(work, 'shots')
mkdirSync(shots, { recursive: true })
const profile = join(work, 'profile')
mkdirSync(profile)
writeFileSync(join(profile, 'translate.json'), JSON.stringify({ target: 'ko', consented: ['claude'] }))
const settingsPath = join(profile, 'settings.json')
const claudeLog = join(work, 'claude.log')
const codexLog = join(work, 'codex.log')
// What each fake CLI reports as the account's models: { mode: 'ok' | 'fail' | 'signedOut', models }.
const claudeCatalog = join(work, 'claude-models.json')
const codexCatalog = join(work, 'codex-models.json')
const claudeModel = (value, displayName, description, resolvedModel) => ({ value, displayName, description, resolvedModel })
const CLAUDE_MODELS = [
  claudeModel('default', 'Default (recommended)', 'Use the default model (currently Opus 5.5)', 'claude-opus-5-5'),
  claudeModel('opus', 'Opus', 'Opus 5.5 · Best for everyday, complex tasks', 'claude-opus-5-5'),
  claudeModel('sonnet', 'Sonnet', 'Sonnet 5.5 · Efficient for routine tasks', 'claude-sonnet-5-5'),
  claudeModel('haiku', 'Haiku', 'Haiku 5.5 · Fastest for quick answers', 'claude-haiku-5-5'),
  claudeModel('fable', 'Fable', 'Fable 5.2 · Most capable', 'claude-fable-5-2'),
  // An older version of a listed model, by its full ID.
  claudeModel('claude-opus-4-8', 'Opus', 'Opus 4.8 · Previous version', 'claude-opus-4-8'),
  claudeModel('bad model', 'Bad', 'Not a model name', 'bad model')
]
const CODEX_MODELS = [
  { id: 'fake-6.2-sol', model: 'fake-6.2-sol', displayName: 'Fake-6.2-Sol', hidden: false, isDefault: true },
  { id: 'fake-6.1-sol', model: 'fake-6.1-sol', displayName: 'Fake-6.1-Sol', hidden: false, isDefault: false },
  { id: 'fake-hidden', model: 'fake-hidden', displayName: 'Hidden', hidden: true, isDefault: false },
  { id: 'fake-luna', model: 'fake-luna', displayName: 'Fake Luna', hidden: false, isDefault: false },
  { id: 'bogus-codex', model: 'bogus-codex', displayName: 'Unavailable Codex', hidden: false, isDefault: false },
  { id: 'bad model', model: 'bad model', displayName: 'Bad', hidden: false, isDefault: false }
]
const setCatalog = (file, value) => writeFileSync(file, JSON.stringify(value))
setCatalog(claudeCatalog, { mode: 'ok', models: CLAUDE_MODELS })
setCatalog(codexCatalog, { mode: 'ok', models: CODEX_MODELS })

// Fake Claude Code: stream-json in and out, with the control protocol's set_model.
const fakeClaude = join(work, 'claude')
writeFileSync(fakeClaude, `#!${process.execPath}
const fs = require('node:fs')
const log = (entry) => fs.appendFileSync(${JSON.stringify(claudeLog)}, JSON.stringify(entry) + '\\n')
const out = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n')
const args = process.argv.slice(2)
const at = args.indexOf('--model')
let model = at >= 0 ? args[at + 1] : 'claude-default'
const pid = process.pid
if (!args.includes('--system-prompt') && args[args.indexOf('--output-format') + 1] === 'stream-json') {
  // PPB reading the model list: the control protocol's initialize, nothing sent to a model.
  require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const msg = JSON.parse(line)
    if (msg.type !== 'control_request' || msg.request.subtype !== 'initialize') return
    const catalog = JSON.parse(fs.readFileSync(${JSON.stringify(claudeCatalog)}, 'utf8'))
    log({ pid, probe: true, mode: catalog.mode, model: at >= 0 ? args[at + 1] : null })
    if (catalog.mode === 'fail') {
      process.stderr.write('fake claude: model list failed\\n')
      process.exit(3)
    }
    const account = catalog.mode === 'signedOut' ? { tokenSource: 'none', apiProvider: 'firstParty' } : { tokenSource: 'claude.ai', apiProvider: 'firstParty' }
    out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { models: catalog.models, account } } })
  })
  return
}
if (args[args.indexOf('--output-format') + 1] === 'json') {
  // Page translation (one-off \`claude -p --output-format json\`), on the panel's model.
  log({ pid, translate: true, model })
  process.stdin.resume()
  process.stdin.on('end', () => {
    if (model === 'fable') {
      process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: "There's an issue with the selected model (" + model + '). It may not exist or you may not have access to it.' }) + '\\n')
      process.exit(1)
    }
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '[]' }) + '\\n')
  })
  return
}
log({ pid, start: true, model: at >= 0 ? args[at + 1] : null })
out({ type: 'system', subtype: 'init', model })
let turns = 0
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.type === 'control_request' && msg.request.subtype === 'set_model') {
    log({ pid, setModel: msg.request.model ?? null })
    model = msg.request.model ?? 'claude-default'
    return out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { model } } })
  }
  if (msg.type !== 'user') return
  turns++
  const text = typeof msg.message.content === 'string' ? msg.message.content : ''
  log({ pid, ask: true, model, turns })
  const reply = () => {
    if (model === 'fable') {
      out({ type: 'assistant', error: 'model_not_found', message: { content: [{ type: 'text', text: 'There is an issue with the selected model.' }] } })
      return out({ type: 'result', subtype: 'success', is_error: true, result: 'There is an issue with the selected model (' + model + ').' })
    }
    out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'claude[' + model + '] turn ' + turns } } })
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok' })
  }
  if (text.includes('slow')) setTimeout(reply, 1500)
  else reply()
})
`, { mode: 0o755 })

// Fake Codex: \`app-server\` speaks enough JSON-RPC for the model list (model/list in pages of
// two, account/read) and a chat.
const fakeCodex = join(work, 'codex')
writeFileSync(fakeCodex, `#!${process.execPath}
const fs = require('node:fs')
const log = (entry) => fs.appendFileSync(${JSON.stringify(codexLog)}, JSON.stringify(entry) + '\\n')
const out = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n')
const pid = process.pid
let turns = 0
const catalog = () => JSON.parse(fs.readFileSync(${JSON.stringify(codexCatalog)}, 'utf8'))
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') return out({ id: msg.id, result: {} })
  if (msg.method === 'account/read') {
    const signedOut = catalog().mode === 'signedOut'
    return out({ id: msg.id, result: { account: signedOut ? null : { type: 'chatgpt' }, requiresOpenaiAuth: true } })
  }
  if (msg.method === 'model/list') {
    const { mode, models } = catalog()
    log({ pid, modelList: true, mode, cursor: msg.params.cursor ?? null })
    if (mode === 'fail') return out({ id: msg.id, error: { code: -32603, message: 'fake codex: model list failed' } })
    const start = Number(msg.params.cursor ?? 0)
    const next = start + 2 < models.length ? String(start + 2) : null
    return out({ id: msg.id, result: { data: models.slice(start, start + 2), nextCursor: next } })
  }
  if (msg.method === 'thread/start') {
    log({ pid, threadStart: true, model: msg.params.model ?? null })
    return out({ id: msg.id, result: { thread: { id: 'thread-' + pid }, model: msg.params.model ?? 'codex-default' } })
  }
  if (msg.method === 'turn/start') {
    turns++
    log({ pid, turn: turns, model: msg.params.model ?? null })
    out({ id: msg.id, result: { turn: { id: 'turn-' + turns } } })
    const threadId = msg.params.threadId
    if ((msg.params.model ?? '').startsWith('bogus')) {
      out({ method: 'error', params: { threadId, willRetry: false, error: { message: "The '" + msg.params.model + "' model is not supported.", codexErrorInfo: 'modelNotFound' } } })
      return out({ method: 'turn/completed', params: { threadId, turn: { status: 'failed', error: { message: 'model not supported' } } } })
    }
    out({ method: 'item/agentMessage/delta', params: { threadId, delta: 'codex turn ' + turns } })
    return out({ method: 'turn/completed', params: { threadId, turn: { status: 'completed' } } })
  }
  if (msg.id !== undefined && msg.method) out({ id: msg.id, result: {} })
})
`, { mode: 0o755 })

const server = createServer((_request, response) => {
  response.setHeader('Content-Type', 'text/html; charset=utf-8')
  response.end(`<!doctype html><html lang="en"><title>Model fixture</title><body><h1>Model fixture</h1>
    <p>${'Every morning the old gardener waters the roses before the sun rises. '.repeat(8)}</p></body></html>`)
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const base = `http://127.0.0.1:${server.address().port}/`

const lines = (file) => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
const settings = () => JSON.parse(readFileSync(settingsPath, 'utf8'))

let app
let ui
async function launch(extra = {}) {
  const env = { ...process.env, ...fakeCliEnv({ claude: fakeClaude, codex: fakeCodex }), PPB_AI_AGENT: 'claude', PPB_LANGUAGE: 'ko' }
  delete env.ELECTRON_RENDERER_URL
  delete env.PPB_CLAUDE_MODEL
  delete env.PPB_CODEX_MODEL
  Object.assign(env, extra)
  app = await electron.launch({ executablePath: electronPath, args: [root, `--user-data-dir=${profile}`], cwd: root, env })
  ui = await app.firstWindow()
  ui.setDefaultTimeout(7000)
  await ui.locator('.sidebar').waitFor()
}

async function menuCommand(label, page = ui) {
  const id = await (await app.browserWindow(page)).evaluate((win) => win.id)
  await app.evaluate(({ BrowserWindow, Menu }, { id, label }) => {
    const find = (items) => {
      for (const item of items) {
        if (item.label === label) return item
        const nested = item.submenu && find(item.submenu.items)
        if (nested) return nested
      }
    }
    const item = find(Menu.getApplicationMenu().items)
    item.click(item, BrowserWindow.fromId(id), {})
  }, { id, label })
}

const picker = (agent = 'Claude') => ui.locator('.sidebar').getByLabel(`${agent} 모델`)
const face = () => ui.locator('.sidebar .model-select-face')
const lastAnswer = () => ui.locator('.messages .turn').last()

async function ask(text) {
  const input = ui.locator('.composer textarea')
  await input.fill(text)
  await input.press('Enter')
}

async function answered(text) {
  await ui.locator('.composer-send:not(.stop)').waitFor()
  if (text) await lastAnswer().getByText(text).waitFor()
}

async function until(check, label, ms = 5000) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  assert.fail(label)
}

const optionValues = (select) => select.locator('option').evaluateAll((options) => options.map((option) => option.value))
const optionTexts = (select) => select.locator('option').evaluateAll((options) => options.map((option) => option.textContent.trim()))
const listStatus = (agent) => ui.evaluate((id) => window.browser.aiModels.get().then((s) => s[id].list.status), agent)
async function listIs(agent, status) {
  const deadline = Date.now() + 8000
  while ((await listStatus(agent)) !== status) {
    if (Date.now() > deadline) {
      const state = await ui.evaluate(() => window.browser.aiModels.get())
      assert.fail(`${agent} list ${status}: ${JSON.stringify(state[agent].list)}`)
    }
    await new Promise((r) => setTimeout(r, 50))
  }
}
const probes = () => lines(claudeLog).filter((e) => e.probe)
const codexLists = () => lines(codexLog).filter((e) => e.modelList && !e.cursor)
const CLAUDE_VALUES = ['', 'opus', 'sonnet', 'haiku', 'fable', 'claude-opus-4-8', ':refresh']
const CODEX_VALUES = ['', 'fake-6.2-sol', 'fake-6.1-sol', 'fake-luna', 'bogus-codex', ':refresh']

let passed = 0
function pass(label) {
  passed++
  console.log(`PASS ${label}`)
}

try {
  await launch()

  // 0) The list is what the CLI reports for the account, with versions; nothing is sent to a model.
  await listIs('claude', 'ready')
  assert.deepEqual(await optionValues(picker()), CLAUDE_VALUES, 'only the reported, well-formed models')
  assert.deepEqual(await optionTexts(picker()), [
    '기본값 (CLI 기본 모델: Opus 5.5 · claude-opus-5-5)',
    'Opus 5.5 · claude-opus-5-5',
    'Sonnet 5.5 · claude-sonnet-5-5',
    'Haiku 5.5 · claude-haiku-5-5',
    'Fable 5.2 · claude-fable-5-2',
    'Opus 4.8',
    '↻ 목록 새로 고침'
  ])
  assert.equal(probes().length, 1, 'the list is read once')
  assert.equal(probes()[0].model, null, 'the list is read without --model')
  assert.equal(lines(claudeLog).filter((e) => e.start || e.ask).length, 0, 'reading the list starts no conversation')
  await ui.screenshot({ path: join(shots, 'light-model-list.png') })
  pass('Claude list from initialize, with versions, default model named')

  // 1) Default: no model argument.
  assert.equal((await face().textContent()).replace('▾', '').trim(), '기본값 · Opus 5.5')
  await ask('first question')
  await answered('claude[claude-default] turn 1')
  const first = lines(claudeLog)
  assert.equal(first[0].model, null, 'default starts claude without --model')
  pass('default model sends no --model')

  // 2) Pick sonnet mid-conversation: saved, sent with set_model, same process (conversation kept).
  await picker().selectOption('sonnet')
  await until(async () => (await face().textContent()).includes('Sonnet 5.5'), 'face shows Sonnet 5.5')
  assert.equal(settings().ai.claude.model, 'sonnet')
  await ask('second question')
  await answered('claude[sonnet] turn 2')
  const afterSwitch = lines(claudeLog)
  assert.deepEqual(afterSwitch.filter((e) => e.start).length, 1, 'no restart for a model change')
  assert.ok(afterSwitch.some((e) => e.setModel === 'sonnet'), 'set_model sonnet sent')
  await ui.locator('.model-change', { hasText: '모델 변경 · Sonnet 5.5' }).waitFor()
  pass('model change mid-conversation keeps the process and shows in the transcript')

  // 3) A new conversation starts the CLI with --model.
  await ui.getByRole('button', { name: '새 대화' }).click()
  await ask('third question')
  await answered('claude[sonnet] turn 1')
  const starts = lines(claudeLog).filter((e) => e.start)
  assert.equal(starts.length, 2)
  assert.equal(starts[1].model, 'sonnet')
  pass('new process gets --model sonnet')

  // 4) The picker and the AI 모델 dialog are locked while an answer runs; the main process refuses too.
  await ask('slow question')
  await until(async () => await picker().isDisabled(), 'picker disabled while answering')
  await menuCommand('AI 모델…')
  const busyDialog = ui.locator('.model-dialog')
  await until(async () => await busyDialog.getByLabel('Claude 모델').isDisabled(), 'dialog locked while answering')
  assert.equal(await busyDialog.getByLabel('Codex 모델').isDisabled(), false, 'the other agent stays changeable')
  await busyDialog.getByText('답변 중에는 모델을 바꿀 수 없습니다').waitFor()
  await assert.rejects(ui.evaluate(() => window.browser.aiModels.set('claude', 'haiku')), /답변 중/)
  await until(async () => !(await busyDialog.getByLabel('Claude 모델').isDisabled()), 'dialog unlocked after the answer', 7000)
  await busyDialog.getByRole('button', { name: '닫기' }).click()
  await answered('turn 2')
  assert.equal(await picker().isDisabled(), false)
  assert.equal(settings().ai.claude.model, 'sonnet')
  pass('picker and dialog locked during an answer')

  // 5) The picker is list-only, even when the renderer invokes the settings IPC directly.
  assert.deepEqual(await optionValues(picker()), CLAUDE_VALUES)
  await assert.rejects(ui.evaluate(() => window.browser.aiModels.set('claude', 'unlisted-model')), /목록에 있는 모델/)
  // A real model name this account wasn't offered, and the resolved ID of an alias, aren't choices either.
  await assert.rejects(ui.evaluate(() => window.browser.aiModels.set('claude', 'claude-opus-4-1')), /목록에 있는 모델/)
  await assert.rejects(ui.evaluate(() => window.browser.aiModels.set('claude', 'claude-opus-5-5')), /목록에 있는 모델/)
  await assert.rejects(ui.evaluate(() => window.browser.aiModels.set('claude', ':refresh')), /올바르지 않습니다/)
  await assert.rejects(ui.evaluate(() => window.browser.aiModels.set('claude', 'bad model')), /올바르지 않습니다/)
  assert.equal(settings().ai.claude.model, 'sonnet')
  pass('main process rejects malformed and unlisted model choices')

  // 6) A listed model may still be refused by the account.
  await picker().selectOption('fable')
  await until(() => settings().ai.claude.model === 'fable', 'Fable saved')
  await ask('sixth question')
  await ui.locator('.msg.error', { hasText: "모델 'fable'을(를) 사용할 수 없습니다" }).waitFor()
  await ui.locator('.composer-send:not(.stop)').waitFor()
  await shotPanel('light-model-error.png')
  // Refused on use: it leaves the list; the saved choice stays, shown as off the list.
  await until(async () => !(await optionValues(picker())).slice(0, -2).includes('fable'), 'refused model leaves the list')
  assert.equal(await picker().inputValue(), 'fable')
  assert.equal(await picker().locator('option:checked').textContent(), 'fable (목록에 없음)')
  assert.equal(await picker().locator('option:checked').isDisabled(), true)
  await assert.rejects(ui.evaluate(() => window.browser.aiModels.set('claude', 'fable')), /목록에 있는 모델/)
  // Page translation runs on the same model: its error says it is the model.
  const { activeId } = await ui.evaluate(() => window.browser.tabs.getState())
  await ui.evaluate(([id, url]) => window.browser.tabs.navigate(id, url), [activeId, base])
  await ui.locator('.translate-main').click({ timeout: 10000 })
  await ui.locator('.translate', { hasText: "모델 'fable'을(를) 사용할 수 없어 번역하지 못했습니다" }).waitFor({ timeout: 10000 })
  assert.ok(lines(claudeLog).some((e) => e.translate && e.model === 'fable'), 'translation used the panel model')
  await ui.screenshot({ path: join(shots, 'light-translate-model-error.png') })
  await ui.getByRole('button', { name: '기본 모델로 되돌리기' }).click()
  await until(async () => (await face().textContent()).includes('기본값'), 'face back to default')
  await ask('question after reverting Fable')
  await answered('claude[claude-default] turn 4')
  assert.equal(lines(claudeLog).filter((e) => e.pid !== undefined && !e.probe && !e.translate).at(-2).setModel, null, 'set_model without a model goes back to the default')
  assert.ok(!(await optionValues(picker())).includes('fable'), 'refused model stays out until the list is read again')
  pass('refused model shows the CLI error, leaves the list and can be reverted')

  // 7) Codex: app-server's model/list (all pages, hidden ones left out), the model on turn/start, the default back in place.
  await ui.getByRole('tab', { name: 'Codex' }).click()
  await listIs('codex', 'ready')
  assert.deepEqual(await optionValues(picker('Codex')), CODEX_VALUES)
  assert.deepEqual(await optionTexts(picker('Codex')), [
    '기본값 (CLI 기본 모델: Fake-6.2-Sol)',
    'Fake-6.2-Sol',
    'Fake-6.1-Sol',
    'Fake Luna',
    'Unavailable Codex',
    '↻ 목록 새로 고침'
  ])
  assert.deepEqual(lines(codexLog).filter((e) => e.modelList).map((e) => e.cursor), [null, '2', '4'], 'every page read')
  assert.equal(lines(codexLog).filter((e) => e.threadStart).length, 0, 'reading the list starts no thread')
  assert.equal((await face().textContent()).replace('▾', '').trim(), '기본값 · Fake-6.2-Sol')
  await assert.rejects(ui.evaluate(() => window.browser.aiModels.set('codex', 'fake-hidden')), /목록에 있는 모델/)
  await assert.rejects(ui.evaluate(() => window.browser.aiModels.set('codex', 'gpt-6.2-sol')), /목록에 있는 모델/)
  await ask('codex one')
  await answered('codex turn 1')
  assert.equal(lines(codexLog).find((e) => e.threadStart).model, null)
  await picker('Codex').selectOption('fake-6.1-sol')
  await until(async () => (await face().textContent()).includes('Fake-6.1-Sol'), 'face shows the older version')
  await picker('Codex').selectOption('fake-luna')
  await until(() => settings().ai.codex?.model === 'fake-luna', 'codex model saved')
  await ask('codex two')
  await answered('codex turn 2')
  assert.equal(lines(codexLog).filter((e) => e.turn).at(-1).model, 'fake-luna')
  await picker('Codex').selectOption('')
  await until(() => settings().ai.codex?.model === undefined, 'codex model cleared')
  await ask('codex three')
  await answered('codex turn 3')
  assert.equal(lines(codexLog).filter((e) => e.turn).at(-1).model, 'codex-default', 'default comes back by name, same thread')
  assert.equal(lines(codexLog).filter((e) => e.threadStart).length, 1)
  await picker('Codex').selectOption('bogus-codex')
  await until(() => settings().ai.codex?.model === 'bogus-codex', 'listed Codex model saved')
  await ask('codex four')
  await ui.locator('.msg.error', { hasText: "모델 'bogus-codex'을(를) 사용할 수 없습니다" }).waitFor()
  await until(async () => !(await optionValues(picker('Codex'))).slice(0, -2).includes('bogus-codex'), 'refused Codex model leaves the list')
  await ui.getByRole('button', { name: '기본 모델로 되돌리기' }).click()
  await picker('Codex').selectOption('fake-6.2-sol')
  pass('codex model list, turn/start model and default in the same thread')

  // 8) The AI 모델 dialog (settings) shares the choice with the panel.
  await menuCommand('AI 모델…')
  const dialog = ui.locator('.model-dialog')
  await dialog.waitFor()
  const withoutRefused = (values, model) => values.filter((v) => v !== model)
  assert.deepEqual(await optionValues(dialog.getByLabel('Claude 모델')), withoutRefused(CLAUDE_VALUES, 'fable'))
  assert.deepEqual(await optionValues(dialog.getByLabel('Codex 모델')), withoutRefused(CODEX_VALUES, 'bogus-codex'))
  assert.equal(await dialog.getByLabel('Claude 모델').locator('option:checked').textContent(), '기본값 (CLI 기본 모델: Opus 5.5 · claude-opus-5-5)')
  await dialog.getByLabel('Claude 모델').selectOption('haiku')
  await dialog.getByLabel('Codex 모델').selectOption('fake-luna')
  // The panel (on Codex) follows the dialog.
  await until(async () => (await face().textContent()).includes('Fake Luna'), 'panel follows the dialog')
  await until(() => settings().ai.claude?.model === 'haiku', 'claude model saved from the dialog')
  await ui.screenshot({ path: join(shots, 'light-settings-dialog.png') })
  await ui.evaluate(() => window.browser.theme.select('dark'))
  await ui.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
  await ui.screenshot({ path: join(shots, 'dark-settings-dialog.png') })
  await ui.evaluate(() => window.browser.theme.select('light'))
  await dialog.getByRole('button', { name: '닫기' }).click()
  await dialog.waitFor({ state: 'detached' })
  await ui.getByRole('tab', { name: 'Claude' }).click()
  await until(async () => (await face().textContent()).includes('Haiku 5.5'), 'claude picker shows Haiku 5.5')
  pass('settings dialog changes the panel model')

  // 9) Incognito: no AI panel there, but the shared model dialog works.
  const opened = app.waitForEvent('window')
  await menuCommand('새 시크릿 창')
  const privateUi = await opened
  await privateUi.locator('.toolbar').waitFor()
  await menuCommand('AI 모델…', privateUi)
  await privateUi.locator('.model-dialog').getByLabel('Codex 모델').selectOption('fake-6.2-sol')
  await until(() => settings().ai.codex?.model === 'fake-6.2-sol', 'incognito dialog saves')
  await privateUi.screenshot({ path: join(shots, 'light-incognito-dialog.png') })
  await (await app.browserWindow(privateUi)).evaluate((win) => win.close())
  pass('incognito window can change the shared setting')

  // 10) Saved choices survive a restart, including an old off-list choice. Invalid env is ignored.
  await app.close()
  const legacy = settings()
  const longName = 'very-long-saved-model-name-for-the-face-' + 'z'.repeat(30)
  legacy.ai.codex.model = longName
  writeFileSync(settingsPath, JSON.stringify(legacy))
  await launch({ PPB_CODEX_MODEL: '$(id)' })
  await until(async () => (await picker().inputValue()) === 'haiku', 'Claude choice survives restart')
  await ui.getByRole('tab', { name: 'Codex' }).click()
  await until(async () => (await picker('Codex').inputValue()) === longName, 'invalid env model ignored; saved choice used')
  await listIs('codex', 'ready')
  assert.equal(await picker('Codex').locator('option:checked').textContent(), `${longName} (목록에 없음)`)
  assert.equal(await picker('Codex').locator('option:checked').isDisabled(), true, 'off-list value is display-only')
  await assert.rejects(ui.evaluate((model) => window.browser.aiModels.set('codex', model), longName), /목록에 있는 모델/)
  assert.equal(await picker('Codex').isDisabled(), false, 'not locked by an ignored env value')
  assert.match(await ui.locator('.sidebar .model-select').getAttribute('title'), /PPB_CODEX_MODEL의 값이 모델 이름으로 올바르지 않아 무시했습니다/)
  await menuCommand('AI 모델…')
  await ui.locator('.model-dialog').getByText('PPB_CODEX_MODEL의 값이 모델 이름으로 올바르지 않아 무시했습니다').waitFor()
  await ui.locator('.model-dialog').getByRole('button', { name: '닫기' }).click()
  // Keep the saved name in the title and the caret visible beside the truncated label.
  const faceLook = await ui.locator('.sidebar .model-select-face').evaluate((el) => {
    const name = el.querySelector('.model-select-name')
    const caret = el.querySelector('.model-select-caret').getBoundingClientRect()
    const box = el.getBoundingClientRect()
    return { ellipsis: getComputedStyle(name).textOverflow, clipped: name.scrollWidth > name.clientWidth, caretInside: caret.right <= box.right && caret.width > 0 }
  })
  assert.deepEqual(faceLook, { ellipsis: 'ellipsis', clipped: true, caretInside: true })
  assert.ok((await ui.locator('.sidebar .model-select').getAttribute('title')).includes(longName))
  await ui.locator('.sidebar').screenshot({ path: join(shots, 'light-long-model-name.png') })
  await ask('use saved off-list Codex model')
  await answered('codex turn 1')
  assert.equal(lines(codexLog).filter((e) => e.threadStart).at(-1).model, longName)
  await picker('Codex').selectOption('fake-6.2-sol')
  await until(() => settings().ai.codex?.model === 'fake-6.2-sol', 'off-list model replaced')
  await until(async () => !(await optionValues(picker('Codex'))).includes(longName), 'off-list option removed')
  await ui.getByRole('tab', { name: 'Claude' }).click()
  await ask('after restart')
  await answered('claude[haiku]')
  assert.equal(lines(claudeLog).filter((e) => e.start).at(-1).model, 'haiku')
  pass('model choice persists across restarts')

  // Immediate replies put the text event and turn completion back to back.
  const quickModels = ['sonnet', '', 'opus', 'haiku']
  for (let i = 0; i < 24; i++) {
    const model = quickModels[i % quickModels.length]
    await picker().selectOption(model)
    await until(() => (settings().ai.claude.model ?? '') === model, `quick turn ${i + 1} model saved`)
    await ask(`Quick question ${i + 1}`)
    await answered(`claude[${model || 'claude-default'}] turn ${i + 2}`)
  }
  pass('24 immediate replies survive model changes without dropping any text')

  // 11) The list changes while PPB runs: 새로 고침 in the dialog reads it again and every picker follows.
  // The saved model (haiku) is gone from the account's list; two versions now share a name.
  assert.equal(settings().ai.claude.model, 'haiku')
  setCatalog(claudeCatalog, {
    mode: 'ok',
    models: [
      ...CLAUDE_MODELS.filter((m) => m.value !== 'haiku' && m.value !== 'sonnet'),
      claudeModel('sonnet', 'Sonnet', 'Sonnet · Efficient for routine tasks', 'claude-sonnet-5-5'),
      claudeModel('claude-sonnet-4-6', 'Sonnet', 'Sonnet · Previous version', 'claude-sonnet-4-6')
    ]
  })
  await menuCommand('AI 모델…')
  const listDialog = ui.locator('.model-dialog')
  const claudeRow = listDialog.locator('.model-dialog-row', { hasText: 'Claude' })
  const codexRow = listDialog.locator('.model-dialog-row', { hasText: 'Codex' })
  const probesBefore = probes().length
  await claudeRow.getByRole('button', { name: '목록 새로 고침' }).click()
  await until(async () => (await optionValues(picker())).includes('claude-sonnet-4-6'), 'panel picker follows the new list')
  assert.equal(probes().length, probesBefore + 1)
  assert.deepEqual(await optionValues(claudeRow.getByLabel('Claude 모델')), ['', 'opus', 'fable', 'claude-opus-4-8', 'sonnet', 'claude-sonnet-4-6', 'haiku', ':refresh'])
  assert.deepEqual((await optionTexts(picker())).slice(4, 7), ['Sonnet (sonnet) · claude-sonnet-5-5', 'Sonnet (claude-sonnet-4-6)', 'haiku (목록에 없음)'])
  assert.equal(await picker().inputValue(), 'haiku', 'the saved choice stays')
  assert.equal(await picker().locator('option:checked').isDisabled(), true)
  await claudeRow.locator('.model-dialog-status', { hasText: '저장된 모델 haiku이(가) 지금 목록에 없습니다' }).waitFor()
  await assert.rejects(ui.evaluate(() => window.browser.aiModels.set('claude', 'haiku')), /목록에 있는 모델/)
  await ui.screenshot({ path: join(shots, 'light-list-changed.png') })
  await claudeRow.getByLabel('Claude 모델').selectOption('claude-sonnet-4-6')
  await until(async () => (await face().textContent()).includes('Sonnet (claude-sonnet-4-6)'), 'same-name versions told apart on the face')
  pass('list read again mid-run; saved model gone from the list shows off-list; same-name versions told apart')

  // 12) The list can't be read: 기본값 only, with the reason and 다시 시도; nothing else is accepted.
  setCatalog(claudeCatalog, { mode: 'fail', models: [] })
  await claudeRow.getByRole('button', { name: '목록 새로 고침' }).click()
  await listIs('claude', 'failed')
  await claudeRow.locator('.model-dialog-status', { hasText: '모델 목록을 불러오지 못해 기본값만 선택할 수 있습니다' }).waitFor()
  assert.deepEqual(await optionValues(picker()), ['', 'claude-sonnet-4-6', ':notice', ':refresh'])
  assert.deepEqual((await optionTexts(picker())).slice(1), ['claude-sonnet-4-6 (목록에 없음)', '모델 목록을 불러오지 못해 기본값만 선택할 수 있습니다', '↻ 다시 시도'])
  assert.match(await claudeRow.locator('.model-dialog-status').getAttribute('title'), /exited \(3\).*model list failed/)
  await assert.rejects(ui.evaluate(() => window.browser.aiModels.set('claude', 'opus')), /목록에 있는 모델/)
  await ui.screenshot({ path: join(shots, 'light-list-failed.png') })
  await ui.evaluate(() => window.browser.theme.select('dark'))
  await ui.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
  await ui.screenshot({ path: join(shots, 'dark-list-failed.png') })
  await ui.evaluate(() => window.browser.theme.select('light'))
  // 기본값 still works while the list is unavailable.
  await claudeRow.getByLabel('Claude 모델').selectOption('')
  await until(() => settings().ai.claude.model === undefined, 'default saved without a list')
  setCatalog(claudeCatalog, { mode: 'ok', models: CLAUDE_MODELS })
  await claudeRow.getByRole('button', { name: '다시 시도' }).click()
  await listIs('claude', 'ready')
  assert.deepEqual(await optionValues(picker()), CLAUDE_VALUES, '다시 시도 brings the list back')
  pass('failed list offers only the default, explains why, and recovers with 다시 시도')

  // 13) Signed out: 기본값 only, with the reason. The panel's own ↻ entry reads the list again.
  setCatalog(codexCatalog, { mode: 'signedOut', models: CODEX_MODELS })
  await codexRow.getByRole('button', { name: '목록 새로 고침' }).click()
  await listIs('codex', 'signedOut')
  await codexRow.locator('.model-dialog-status', { hasText: 'Codex CLI에 로그인되어 있지 않아 기본값만 선택할 수 있습니다' }).waitFor()
  assert.deepEqual(await optionValues(codexRow.getByLabel('Codex 모델')), ['', 'fake-6.2-sol', ':notice', ':refresh'])
  await ui.screenshot({ path: join(shots, 'light-list-signed-out.png') })
  await listDialog.getByRole('button', { name: '닫기' }).click()
  setCatalog(codexCatalog, { mode: 'ok', models: CODEX_MODELS.filter((m) => m.id !== 'fake-6.1-sol') })
  await ui.getByRole('tab', { name: 'Codex' }).click()
  const listsBefore = codexLists().length
  await picker('Codex').selectOption(':refresh')
  await listIs('codex', 'ready')
  assert.equal(codexLists().length, listsBefore + 1)
  assert.equal(await picker('Codex').inputValue(), 'fake-6.2-sol', 'picking ↻ keeps the model')
  assert.deepEqual(await optionValues(picker('Codex')), ['', 'fake-6.2-sol', 'fake-luna', 'bogus-codex', ':refresh'])
  assert.equal(settings().ai.codex.model, 'fake-6.2-sol')
  await ui.getByRole('tab', { name: 'Claude' }).click()
  pass('signed-out CLI offers only the default; the panel can read the list again')

  // Four docks, light and dark.
  for (const theme of ['light', 'dark']) {
    await ui.evaluate((t) => window.browser.theme.select(t), theme)
    await ui.waitForFunction((t) => document.documentElement.dataset.theme === t, theme)
    for (const side of ['right', 'left', 'top', 'bottom']) {
      await ui.getByRole('button', { name: 'AI 패널 위치' }).click()
      await ui.getByRole('button', { name: { left: '왼쪽에 두기', right: '오른쪽에 두기', top: '위에 두기', bottom: '아래에 두기' }[side] }).click()
      await ui.locator(`.main[data-dock="${side}"]`).waitFor()
      const box = await picker().boundingBox()
      const panel = await ui.locator('.sidebar').boundingBox()
      assert.ok(box && box.width > 0, `picker visible (${side})`)
      assert.ok(box.x >= panel.x && box.x + box.width <= panel.x + panel.width + 1, `picker inside the panel (${side})`)
      await ui.waitForTimeout(150)
      await ui.screenshot({ path: join(shots, `${theme}-dock-${side}.png`) })
    }
  }
  await ui.getByRole('button', { name: 'AI 패널 위치' }).click()
  await ui.getByRole('button', { name: '오른쪽에 두기' }).click()
  await ui.evaluate(() => window.browser.theme.select('light'))
  pass('picker inside the panel in four docks, light and dark')

  await ui.getByRole('tab', { name: 'Claude' }).click()
  await picker().selectOption('opus')
  await until(() => settings().ai.claude.model === 'opus', 'opus saved before the environment override')

  await app.close()
  const envModel = 'configured-claude-model'
  await launch({ PPB_CLAUDE_MODEL: envModel })
  await until(async () => (await picker().inputValue()) === envModel, 'picker shows environment model')
  assert.equal(await picker().isDisabled(), true, 'valid off-list env value locks the picker')
  await menuCommand('AI 모델…')
  const envDialog = ui.locator('.model-dialog')
  await until(async () => (await envDialog.getByLabel('Claude 모델').inputValue()) === envModel, 'dialog shows environment model')
  assert.equal(await envDialog.getByLabel('Claude 모델').isDisabled(), true)
  await envDialog.getByRole('button', { name: '닫기' }).click()
  await ask('use off-list environment model')
  await answered(`claude[${envModel}] turn 1`)
  assert.equal(settings().ai.claude.model, 'opus', 'environment override leaves the saved choice intact')
  pass('valid off-list environment model is applied and locks both pickers')

  console.log(`\n${passed} passed. screenshots: ${shots}`)
} finally {
  await app?.close().catch(() => {})
  server.close()
}

async function shotPanel(name) {
  await ui.screenshot({ path: join(shots, name) })
}
