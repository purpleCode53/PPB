// Error paths with fake CLIs (no real AI calls, except the copy-button check at the top).
//
//   npm run build && node test/translate/e2e-errors.mjs [repo] [out-dir]
import { createRequire } from 'node:module'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { fakeCliEnv } from '../fakeCli.mjs'
const REPO = process.argv[2] ?? fileURLToPath(new URL('../..', import.meta.url))
const OUT = process.argv[3] ?? mkdtempSync(join(tmpdir(), 'ppb-translate-e2e-'))
const require = createRequire(join(REPO, 'package.json'))
const { _electron } = require('playwright')
const server = spawn(process.execPath, [join(REPO, 'test/translate/server.mjs')], { stdio: 'ignore' })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
await sleep(500)
const check = (n, ok, d = '') => console.log(`${ok ? '✅' : '❌'} ${n}${d ? ' — ' + d : ''}`)

// Fake CLIs for both agents, except the copy-button check, which needs a real Claude translation
// (`realClaude`: PPB finds the user's claude as usual; Codex stays a stub).
function launchEnv(env) {
  const out = { ...process.env, PPB_LANGUAGE: 'ko', ...fakeCliEnv(), ...env }
  if (env.realClaude) {
    if (process.env.PPB_CLAUDE_PATH) out.PPB_CLAUDE_PATH = process.env.PPB_CLAUDE_PATH
    else delete out.PPB_CLAUDE_PATH
  }
  delete out.realClaude
  return out
}

async function launch(env = {}) {
  const userData = mkdtempSync(join(tmpdir(), 'ppb-tr-'))
  writeFileSync(join(userData, 'translate.json'), JSON.stringify({ target: 'ko', consented: ['claude'] }))
  const app = await _electron.launch({ executablePath: require('electron'), args: [join(REPO, 'out/main/index.js'), `--user-data-dir=${userData}`], cwd: REPO, env: launchEnv(env) })
  const ui = await app.firstWindow()
  await ui.waitForSelector('.toolbar')
  await app.evaluate(({ Menu }) => {
    globalThis.__menus = []
    Menu.buildFromTemplate = (t) => (globalThis.__menus.push(t), { popup: (o) => o?.callback?.() })
  })
  return { app, ui }
}
const go = async (ui, path) => {
  const { activeId } = await ui.evaluate(() => window.browser.tabs.getState())
  await ui.evaluate(([id, u]) => window.browser.tabs.navigate(id, u), [activeId, 'http://localhost:8770' + path])
  await sleep(1800)
}
const tbText = (ui) => ui.evaluate(() => document.querySelector('.translate')?.textContent ?? null)

// 1) copy button + toolbar screenshot (the real Claude)
let { app, ui } = await launch({ realClaude: true })
await go(ui, '/en')
await ui.screenshot({ path: join(OUT, 'toolbar-offer.png'), clip: { x: 0, y: 0, width: 1400, height: 90 } })
await ui.click('.translate-main')
await sleep(400)
await ui.screenshot({ path: join(OUT, 'toolbar-progress.png'), clip: { x: 0, y: 0, width: 1400, height: 90 } })
for (let i = 0; i < 200 && !((await tbText(ui)) ?? '').includes('원문'); i++) await sleep(300)
await ui.screenshot({ path: join(OUT, 'toolbar-done.png'), clip: { x: 0, y: 0, width: 1400, height: 90 } })
await go(ui, '/ja')
const result = await app.evaluate(async ({ webContents, clipboard }) => {
  const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith('http://localhost:8770'))
  const sel = await wc.executeJavaScript(`(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('p')); getSelection().removeAllRanges(); getSelection().addRange(r); return getSelection().toString() })()`)
  globalThis.__menus.length = 0
  wc.emit('context-menu', { preventDefault() {} }, { isEditable: false, formControlType: 'none', selectionText: sel })
  globalThis.__menus.at(-1)[0].click()
  clipboard.writeText('before')
  return sel
})
await sleep(10000)
const clip = await app.evaluate(async ({ webContents, clipboard }) => {
  const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith('http://localhost:8770'))
  wc.focus()
  for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, x: 517, y: 218, button: 'left', clickCount: 1 })
  await new Promise((r) => setTimeout(r, 800))
  return clipboard.readText()
})
check('선택 번역 팝업의 복사 버튼', /[가-힣]/.test(clip), clip)
await app.close()

// 2) usage-limit error is explained
;({ app, ui } = await launch({ PPB_CLAUDE_PATH: join(REPO, 'test/translate/fake-claude-limit.sh') }))
await go(ui, '/en')
await ui.click('.translate-main')
let t = null
for (let i = 0; i < 40; i++) {
  t = await tbText(ui)
  if (t && t.includes('한도')) break
  await sleep(250)
}
check('사용량 한도 오류를 문장으로 표시', !!t && t.includes('사용량 한도'), t)
check('오류 후 원문 유지·번역 버튼 복귀', (t ?? '').startsWith('번역'))
await ui.screenshot({ path: join(OUT, 'toolbar-error.png'), clip: { x: 0, y: 0, width: 1400, height: 90 } })
await app.close()

// 3) replies that are never a JSON array: an error, not "translated"
;({ app, ui } = await launch({ PPB_CLAUDE_PATH: join(REPO, 'test/translate/fake-claude-garbage.sh') }))
await go(ui, '/en')
await ui.click('.translate-main')
t = null
for (let i = 0; i < 60; i++) {
  t = await tbText(ui)
  if (t && t.includes('읽지 못했')) break
  await sleep(250)
}
check('비JSON 응답: 오류 문구 표시', !!t && t.includes('AI의 답을 번역 결과로 읽지 못했습니다'), t)
check('비JSON 응답: "원문 보기"/"일부만 번역됨"이 아니라 다시 "번역"', !!t && t.startsWith('번역') && !t.includes('원문 보기') && !t.includes('일부만'), t)
const p1 = await app.evaluate(async ({ webContents }) => {
  const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith('http://localhost:8770'))
  return wc.executeJavaScript('p1.textContent')
})
check('비JSON 응답: 원문 그대로', p1 === 'Every morning the old gardener waters the roses before the sun rises.', p1)
await app.close()
server.kill()
