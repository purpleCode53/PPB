// npm run build && node test/ai-models/e2e.mjs [screenshot-directory]
//
// The model picked for each agent reaches the CLI: fake `claude` and `codex` executables log the
// arguments and protocol messages PPB sends them. Also checks the conversation carries on across a
// model change, invalid and refused models, the way back to the default, the AI 모델 dialog, the
// setting surviving a restart, an incognito window, and screenshots of four docks in both themes.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'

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
if (args[args.indexOf('--output-format') + 1] === 'json') {
  // Page translation (one-off \`claude -p --output-format json\`), on the panel's model.
  log({ pid, translate: true, model })
  process.stdin.resume()
  process.stdin.on('end', () => {
    if (model.startsWith('denied')) {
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
    if (msg.request.model && msg.request.model.startsWith('bogus')) {
      return out({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: "Model '" + msg.request.model + "' not found", error_code: 'not_found' } })
    }
    model = msg.request.model ?? 'claude-default'
    return out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { model } } })
  }
  if (msg.type !== 'user') return
  turns++
  const text = typeof msg.message.content === 'string' ? msg.message.content : ''
  log({ pid, ask: true, model, turns })
  const reply = () => {
    if (model.startsWith('denied')) {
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

// Fake Codex: \`debug models\` prints a catalog; \`app-server\` speaks enough JSON-RPC for a chat.
const fakeCodex = join(work, 'codex')
writeFileSync(fakeCodex, `#!${process.execPath}
const fs = require('node:fs')
const log = (entry) => fs.appendFileSync(${JSON.stringify(codexLog)}, JSON.stringify(entry) + '\\n')
const out = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n')
const args = process.argv.slice(2)
if (args[0] === 'debug' && args[1] === 'models') {
  log({ catalog: true })
  process.stdout.write(JSON.stringify({ models: [
    { slug: 'fake-sol', display_name: 'Fake Sol', visibility: 'list' },
    { slug: 'fake-hidden', display_name: 'Hidden', visibility: 'hide' },
    { slug: 'fake-luna', display_name: 'Fake Luna', visibility: 'list' },
    { slug: 'bad model', display_name: 'Bad', visibility: 'list' }
  ] }))
  process.exit(0)
}
const pid = process.pid
let turns = 0
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line)
  if (msg.method === 'initialize') return out({ id: msg.id, result: {} })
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
  const env = { ...process.env, PPB_CLAUDE_PATH: fakeClaude, PPB_CODEX_PATH: fakeCodex, PPB_AI_AGENT: 'claude' }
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

let passed = 0
function pass(label) {
  passed++
  console.log(`PASS ${label}`)
}

try {
  await launch()

  // 1) Default: no model argument.
  assert.equal((await face().textContent()).replace('▾', '').trim(), '기본값')
  await ask('first question')
  await answered('claude[claude-default] turn 1')
  const first = lines(claudeLog)
  assert.equal(first[0].model, null, 'default starts claude without --model')
  pass('default model sends no --model')

  // 2) Pick sonnet mid-conversation: saved, sent with set_model, same process (conversation kept).
  await picker().selectOption('sonnet')
  await until(async () => (await face().textContent()).includes('Sonnet'), 'face shows Sonnet')
  assert.equal(settings().ai.claude.model, 'sonnet')
  await ask('second question')
  await answered('claude[sonnet] turn 2')
  const afterSwitch = lines(claudeLog)
  assert.deepEqual(afterSwitch.filter((e) => e.start).length, 1, 'no restart for a model change')
  assert.ok(afterSwitch.some((e) => e.setModel === 'sonnet'), 'set_model sonnet sent')
  await ui.locator('.model-change', { hasText: '모델 변경 · Sonnet' }).waitFor()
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

  // 5) 직접 입력: invalid characters are refused before saving.
  await picker().selectOption({ label: '직접 입력…' })
  const custom = ui.locator('.sidebar .model-select.custom input')
  await custom.fill('bad model; rm -rf')
  await custom.press('Enter')
  await ui.locator('.sidebar .model-select.custom [role="alert"]').waitFor()
  assert.equal(settings().ai.claude.model, 'sonnet', 'invalid custom model not saved')
  // 101 characters: refused as a whole, not cut to 100 and saved.
  await custom.fill('')
  const tooLongModel = 'x'.repeat(101)
  await ui.keyboard.insertText(tooLongModel)
  assert.equal((await custom.inputValue()).length, 101, 'the field keeps all 101 characters')
  await custom.press('Enter')
  await ui.locator('.sidebar .model-select.custom [role="alert"]', { hasText: '100자 이하' }).waitFor()
  assert.equal(settings().ai.claude.model, 'sonnet', '101-character model not saved')
  await custom.press('Escape')
  await ask('question after rejecting the long model')
  await answered('claude[sonnet] turn 3')
  assert.ok(!lines(claudeLog).some((entry) => entry.setModel === tooLongModel.slice(0, 100) || entry.setModel === tooLongModel),
    'neither the truncated nor the full model is sent to the CLI')
  await picker().selectOption({ label: '직접 입력…' })
  // A model the CLI doesn't know: readable error, then back to the default.
  await custom.fill('bogus-model')
  await custom.press('Enter')
  await until(async () => (await face().textContent()).includes('bogus-model'), 'face shows custom model')
  await ask('fourth question')
  await ui.locator('.msg.error', { hasText: "모델 'bogus-model'을(를) 사용할 수 없습니다" }).waitFor()
  await ui.locator('.msg.error', { hasText: 'not found' }).waitFor()
  await ui.locator('.composer-send:not(.stop)').waitFor()
  await shotPanel('light-model-error.png')
  await ui.getByRole('button', { name: '기본 모델로 되돌리기' }).click()
  await until(async () => (await face().textContent()).includes('기본값'), 'face back to default')
  assert.equal(settings().ai.claude.model, undefined)
  await ask('fifth question')
  await answered('claude[claude-default]')
  assert.equal(lines(claudeLog).at(-2).setModel, null, 'set_model without a model goes back to the default')
  pass('invalid and unknown models: readable errors and the way back to the default')

  // 6) A model the account may not use (the CLI's synthetic model_not_found reply).
  await picker().selectOption({ label: '직접 입력…' })
  await ui.locator('.sidebar .model-select.custom input').fill('denied-model')
  await ui.locator('.sidebar .model-select.custom input').press('Enter')
  await ask('sixth question')
  await ui.locator('.msg.error', { hasText: "모델 'denied-model'을(를) 사용할 수 없습니다" }).waitFor()
  // Page translation runs on the same model: its error says it is the model.
  const { activeId } = await ui.evaluate(() => window.browser.tabs.getState())
  await ui.evaluate(([id, url]) => window.browser.tabs.navigate(id, url), [activeId, base])
  await ui.locator('.translate-main').click({ timeout: 10000 })
  await ui.locator('.translate', { hasText: "모델 'denied-model'을(를) 사용할 수 없어 번역하지 못했습니다" }).waitFor({ timeout: 10000 })
  assert.ok(lines(claudeLog).some((e) => e.translate && e.model === 'denied-model'), 'translation used the panel model')
  await ui.screenshot({ path: join(shots, 'light-translate-model-error.png') })
  await ui.getByRole('button', { name: '기본 모델로 되돌리기' }).click()
  await until(async () => (await face().textContent()).includes('기본값'), 'face back to default')
  pass('refused model shows the CLI error and can be reverted')

  // 7) Codex: the CLI's own model list, the model on turn/start, the default back in place.
  await ui.getByRole('tab', { name: 'Codex' }).click()
  const options = await picker('Codex').locator('option').allTextContents()
  assert.ok(options.includes('Fake Sol') && options.includes('Fake Luna'), `codex catalog used: ${options}`)
  assert.ok(!options.includes('Hidden') && !options.includes('Bad'), 'hidden and invalid catalog entries dropped')
  await ask('codex one')
  await answered('codex turn 1')
  assert.equal(lines(codexLog).find((e) => e.threadStart).model, null)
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
  await picker('Codex').selectOption({ label: '직접 입력…' })
  await ui.locator('.sidebar .model-select.custom input').fill('bogus-codex')
  await ui.locator('.sidebar .model-select.custom input').press('Enter')
  await ask('codex four')
  await ui.locator('.msg.error', { hasText: "모델 'bogus-codex'을(를) 사용할 수 없습니다" }).waitFor()
  await ui.getByRole('button', { name: '기본 모델로 되돌리기' }).click()
  await picker('Codex').selectOption('fake-sol')
  pass('codex model list, turn/start model and default in the same thread')

  // 8) The AI 모델 dialog (settings) shares the choice with the panel.
  await menuCommand('AI 모델…')
  const dialog = ui.locator('.model-dialog')
  await dialog.waitFor()
  await dialog.getByLabel('Claude 모델').selectOption({ label: '직접 입력…' })
  const dialogCustom = dialog.getByRole('textbox', { name: 'Claude 모델' })
  await dialogCustom.focus()
  await ui.keyboard.insertText(tooLongModel)
  assert.equal(await dialogCustom.inputValue(), tooLongModel)
  await dialogCustom.press('Enter')
  await dialog.getByRole('alert').filter({ hasText: '100자 이하' }).waitFor()
  assert.equal(settings().ai.claude?.model, undefined, 'dialog leaves the default selected after rejection')
  await dialogCustom.press('Escape')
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
  await until(async () => (await face().textContent()).includes('Haiku'), 'claude picker shows Haiku')
  pass('settings dialog changes the panel model')

  // 9) Incognito: no AI panel there, but the shared model dialog works.
  const opened = app.waitForEvent('window')
  await menuCommand('새 시크릿 창')
  const privateUi = await opened
  await privateUi.locator('.toolbar').waitFor()
  await menuCommand('AI 모델…', privateUi)
  await privateUi.locator('.model-dialog').getByLabel('Codex 모델').selectOption('fake-sol')
  await until(() => settings().ai.codex?.model === 'fake-sol', 'incognito dialog saves')
  await privateUi.screenshot({ path: join(shots, 'light-incognito-dialog.png') })
  await (await app.browserWindow(privateUi)).evaluate((win) => win.close())
  pass('incognito window can change the shared setting')

  // 10) The choice survives a restart. An invalid PPB_CODEX_MODEL is ignored, not a lock.
  await app.close()
  await launch({ PPB_CODEX_MODEL: '$(id)' })
  assert.equal(await picker().inputValue(), 'haiku')
  await ui.getByRole('tab', { name: 'Codex' }).click()
  assert.equal(await picker('Codex').inputValue(), 'fake-sol', 'invalid env model ignored; saved choice used')
  assert.equal(await picker('Codex').isDisabled(), false, 'not locked by an ignored env value')
  assert.match(await ui.locator('.sidebar .model-select').getAttribute('title'), /PPB_CODEX_MODEL의 값이 모델 이름으로 올바르지 않아 무시했습니다/)
  await menuCommand('AI 모델…')
  await ui.locator('.model-dialog').getByText('PPB_CODEX_MODEL의 값이 모델 이름으로 올바르지 않아 무시했습니다').waitFor()
  await ui.locator('.model-dialog').getByRole('button', { name: '닫기' }).click()
  // A long custom name ends in … with the ▾ still showing; the title has the whole name.
  const longName = 'very-long-custom-model-name-for-the-face-' + 'z'.repeat(30)
  await picker('Codex').selectOption({ label: '직접 입력…' })
  await ui.locator('.sidebar .model-select.custom input').fill(longName)
  await ui.locator('.sidebar .model-select.custom input').press('Enter')
  await until(async () => (await face().textContent()).includes('very-long'), 'face shows the long name')
  const faceLook = await ui.locator('.sidebar .model-select-face').evaluate((el) => {
    const name = el.querySelector('.model-select-name')
    const caret = el.querySelector('.model-select-caret').getBoundingClientRect()
    const box = el.getBoundingClientRect()
    return { ellipsis: getComputedStyle(name).textOverflow, clipped: name.scrollWidth > name.clientWidth, caretInside: caret.right <= box.right && caret.width > 0 }
  })
  assert.deepEqual(faceLook, { ellipsis: 'ellipsis', clipped: true, caretInside: true })
  assert.ok((await ui.locator('.sidebar .model-select').getAttribute('title')).includes(longName))
  await ui.locator('.sidebar').screenshot({ path: join(shots, 'light-long-model-name.png') })
  await picker('Codex').selectOption('fake-sol')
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

  // 11) Four docks, light and dark.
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

  console.log(`\n${passed} passed. screenshots: ${shots}`)
} finally {
  await app?.close().catch(() => {})
  server.close()
}

async function shotPanel(name) {
  await ui.screenshot({ path: join(shots, name) })
}
