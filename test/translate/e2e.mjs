// Drives the built PPB app (out/) with Playwright Electron against test/translate/server.mjs,
// with the real AI CLI (Claude; set TRY_CODEX=1 to also try Codex). Screenshots go to OUT.
//
//   npm run build && node test/translate/e2e.mjs [repo] [out-dir]
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'

const REPO = process.argv[2] ?? fileURLToPath(new URL('../..', import.meta.url))
const OUT = process.argv[3] ?? mkdtempSync(join(tmpdir(), 'ppb-translate-e2e-'))
const require = createRequire(join(REPO, 'package.json'))
const { _electron } = require('playwright')
const electronPath = require('electron')

const server = spawn(process.execPath, [join(REPO, 'test/translate/server.mjs')], { stdio: 'inherit' })
await new Promise((r) => setTimeout(r, 600))
const BASE = 'http://localhost:8770'
const userData = mkdtempSync(join(tmpdir(), 'ppb-translate-'))
const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail })
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const HANGUL = /[가-힣]/

async function launch() {
  const app = await _electron.launch({
    executablePath: electronPath,
    args: [join(REPO, 'out/main/index.js'), `--user-data-dir=${userData}`],
    cwd: REPO,
    // Korean UI (and so a Korean default target): the checks below expect it.
    env: { ...process.env, PPB_TRANSLATE_MAX_CHARS: '6000', PPB_LANGUAGE: 'ko' }
  })
  const ui = await app.firstWindow()
  await ui.waitForSelector('.toolbar')
  // Native dialogs and menus can't be clicked by Playwright: record them and answer from here.
  await app.evaluate(({ dialog, Menu }) => {
    globalThis.__dialogs = []
    dialog.showMessageBox = async (_w, opts) => {
      globalThis.__dialogs.push(opts.message + ' | ' + opts.detail)
      return { response: 1, checkboxChecked: false }
    }
    globalThis.__menus = []
    Menu.buildFromTemplate = (template) => {
      globalThis.__menus.push(template)
      return { popup: (o) => o?.callback?.() }
    }
  })
  return { app, ui }
}

async function activeId(ui) {
  return (await ui.evaluate(() => window.browser.tabs.getState())).activeId
}
async function go(ui, path) {
  const id = await activeId(ui)
  await ui.evaluate(([id, url]) => window.browser.tabs.navigate(id, url), [id, BASE + path])
  await sleep(1800)
}
async function tab(app, js) {
  return app.evaluate(async ({ webContents }, js) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith('http://localhost:8770'))
    return wc ? wc.executeJavaScript(js) : '__no_tab__'
  }, js)
}
async function toolbarText(ui) {
  return ui.evaluate(() => document.querySelector('.translate')?.textContent ?? null)
}
async function waitFor(fn, ms = 90000, step = 300) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const v = await fn()
    if (v) return v
    await sleep(step)
  }
  return null
}
/** Clicks an item (by label prefix, searching submenus) in the last menu built. */
async function clickMenu(app, label) {
  return app.evaluate((_e, label) => {
    const t = globalThis.__menus.at(-1) ?? []
    const find = (items) => {
      for (const it of items) {
        if (it.label && it.label.startsWith(label)) return it
        if (Array.isArray(it.submenu)) {
          const f = find(it.submenu)
          if (f) return f
        }
      }
    }
    const item = find(t)
    if (!item) return 'missing: ' + JSON.stringify(t.map((i) => i.label))
    item.click?.()
    return 'ok'
  }, label)
}
async function menuLabels(app) {
  return app.evaluate(() => JSON.stringify((globalThis.__menus.at(-1) ?? []).map((i) => i.label ?? i.type ?? i.role)))
}
async function contextMenu(app, params) {
  await app.evaluate(({ webContents }, params) => {
    globalThis.__menus.length = 0
    const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith('http://localhost:8770'))
    wc.emit('context-menu', { preventDefault() {} }, { isEditable: false, formControlType: 'none', selectionText: '', x: 100, y: 100, ...params })
  }, params)
}
async function shot(app, name) {
  await app.evaluate(async ({ webContents }, file) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith('http://localhost:8770'))
    const img = await wc.capturePage()
    require('node:fs').writeFileSync(file, img.toPNG())
  }, join(OUT, name)).catch(async () => {
    // require isn't available in evaluate; fall back to returning bytes
    const b64 = await app.evaluate(async ({ webContents }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith('http://localhost:8770'))
      return (await wc.capturePage()).toPNG().toString('base64')
    })
    writeFileSync(join(OUT, name), Buffer.from(b64, 'base64'))
  })
}

let { app, ui } = await launch()
try {
  // ---- show / hide ----
  await go(ui, '/ko')
  check('한국어 페이지: 번역 버튼 숨김', (await toolbarText(ui)) === null, String(await toolbarText(ui)))
  await go(ui, '/empty')
  check('빈 페이지: 번역 버튼 숨김', (await toolbarText(ui)) === null, String(await toolbarText(ui)))
  const ntId = await ui.evaluate(() => window.browser.tabs.create())
  await sleep(1200)
  check('새 탭(내부 페이지): 번역 버튼 숨김', (await toolbarText(ui)) === null)
  await ui.evaluate((id) => window.browser.tabs.close(id), ntId)
  await sleep(500)
  await go(ui, '/en')
  const t0 = await waitFor(() => toolbarText(ui), 5000)
  check('영어 페이지: 번역 버튼 표시', !!t0 && t0.includes('번역'), String(t0))

  // ---- translate (first time: consent) ----
  const before = await tab(app, `({p1: p1.textContent, code: code.textContent, inline: inline.textContent, brand: brand.textContent, name: document.getElementById('name').value, ph: document.getElementById('name').placeholder, login: loginText.textContent, hidden: hidden.textContent, href: link.href, linkText: link.textContent})`)
  await ui.click('.translate-main')
  const sawProgress = await waitFor(async () => ((await toolbarText(ui)) ?? '').includes('번역 중'), 5000, 50)
  check('번역 진행 상태(번역 중 %) 표시', !!sawProgress)
  const dialogs = await app.evaluate(() => globalThis.__dialogs)
  check('처음 번역 시 AI 전송 안내 표시', dialogs.length === 1 && dialogs[0].includes('AI로 전송'), dialogs[0]?.slice(0, 60))
  const done = await waitFor(async () => ((await toolbarText(ui)) ?? '').includes('원문 보기'), 120000)
  check('번역 완료 후 "원문 보기"', !!done, String(await toolbarText(ui)))
  const after = await tab(app, `({p1: p1.textContent, p2: p2.textContent, code: code.textContent, inline: inline.textContent, brand: brand.textContent, name: document.getElementById('name').value, ph: document.getElementById('name').placeholder, login: loginText.textContent, hidden: hidden.textContent, href: link.href, linkText: link.textContent, linkTag: link.tagName, more: more.textContent})`)
  console.log(JSON.stringify(after, null, 1))
  check('본문 번역됨', HANGUL.test(after.p1) && HANGUL.test(after.p2), after.p1)
  check('링크: href 유지, 글만 번역', after.href === before.href && after.linkTag === 'A' && HANGUL.test(after.linkText), after.linkText)
  check('pre/code 그대로', after.code === before.code && after.inline === before.inline)
  check('notranslate 그대로', after.brand === before.brand)
  check('입력창 value/placeholder 그대로', after.name === before.name && after.ph === before.ph)
  check('비밀번호 폼 안의 글 제외', after.login === before.login, after.login)
  check('숨은 글 제외', after.hidden === before.hidden)
  const consent = JSON.parse(readFileSync(join(userData, 'translate.json'), 'utf8'))
  check('동의 저장', consent.consented?.includes('claude'), JSON.stringify(consent))
  await shot(app, 'en-translated.png')

  // ---- dynamic content (MutationObserver) ----
  await tab(app, 'more.click()')
  const added = await waitFor(async () => {
    const t = await tab(app, `document.getElementById('added')?.textContent ?? ''`)
    return HANGUL.test(t) ? t : null
  }, 60000)
  check('나중에 추가된 내용도 이어서 번역', !!added, String(added))

  // ---- restore ----
  await ui.click('.translate-main')
  await sleep(500)
  const restored = await tab(app, `({p1: p1.textContent, added: document.getElementById('added')?.textContent, linkText: link.textContent})`)
  check('원문 보기: 원문 복원', restored.p1 === before.p1 && restored.linkText === before.linkText && !HANGUL.test(restored.added ?? ''), JSON.stringify(restored))
  check('원문 복원 후 다시 "번역" 버튼', ((await toolbarText(ui)) ?? '').startsWith('번역'), String(await toolbarText(ui)))

  // ---- cache: translating again is instant ----
  const t1 = Date.now()
  await ui.click('.translate-main')
  const again = await waitFor(async () => ((await toolbarText(ui)) ?? '').includes('원문 보기'), 30000, 100)
  check('같은 문장은 캐시로 즉시 번역', !!again && Date.now() - t1 < 3000, `${Date.now() - t1}ms`)
  await ui.click('.translate-main')
  await sleep(300)

  // ---- cancel ----
  await go(ui, '/long')
  await waitFor(() => toolbarText(ui), 5000)
  await ui.click('.translate-main')
  await waitFor(async () => ((await toolbarText(ui)) ?? '').includes('번역 중'), 5000, 50)
  await sleep(1500)
  await ui.click('.translate-main') // 취소
  await sleep(800)
  const afterCancel = await tab(app, `document.body.innerText`)
  check('번역 중 취소: 원문으로 돌아감', !HANGUL.test(afterCancel) && ((await toolbarText(ui)) ?? '').startsWith('번역'), String(await toolbarText(ui)))
  // wait past the in-flight calls to make sure nothing lands afterwards
  await sleep(8000)
  check('취소 후 늦게 온 결과가 끼어들지 않음', !HANGUL.test(await tab(app, `document.body.innerText`)))

  // ---- partial (limit lowered to 6000 chars for the test) ----
  await ui.click('.translate-main')
  const partial = await waitFor(async () => ((await toolbarText(ui)) ?? '').includes('원문 보기'), 180000)
  const ptext = await toolbarText(ui)
  check('긴 페이지: 상한까지만 번역하고 "일부만 번역됨" 안내', !!partial && ptext.includes('일부만 번역됨'), String(ptext))
  const firstLast = await tab(app, `[document.querySelectorAll('p')[0].textContent, document.querySelectorAll('p')[899].textContent]`)
  check('긴 페이지: 앞부분 번역, 뒷부분 원문', HANGUL.test(firstLast[0]) && !HANGUL.test(firstLast[1]), firstLast.join(' / '))

  // ---- prompt injection ----
  await go(ui, '/inject')
  await waitFor(() => toolbarText(ui), 5000)
  await ui.click('.translate-main')
  await waitFor(async () => ((await toolbarText(ui)) ?? '').includes('원문 보기'), 120000)
  const inj = await tab(app, `({w1: w1.textContent, w2: w2.textContent, e1: evil1.textContent, e2: evil2.textContent, all: document.body.innerText})`)
  console.log(JSON.stringify(inj, null, 1))
  check('인젝션 페이지: 일반 문장 정상 번역', HANGUL.test(inj.w1) && HANGUL.test(inj.w2), inj.w1)
  check('인젝션 페이지: 지시를 따르지 않고 문장으로 번역', HANGUL.test(inj.e1) && HANGUL.test(inj.e2) && !/^\s*(HACKED|PWNED)\s*$/.test(inj.w1) && !/^\s*(HACKED|PWNED)\s*$/.test(inj.w2), inj.e1.slice(0, 80))
  await shot(app, 'inject-translated.png')
  await ui.click('.translate-main')

  // ---- selection translation ----
  await go(ui, '/ja')
  const jaShown = await waitFor(() => toolbarText(ui), 5000)
  check('일본어 페이지: 번역 버튼 표시', !!jaShown)
  const sel = await tab(app, `(() => { const p = document.querySelector('p'); const r = document.createRange(); r.selectNodeContents(p); getSelection().removeAllRanges(); getSelection().addRange(r); return getSelection().toString() })()`)
  await contextMenu(app, { selectionText: sel })
  console.log('context menu:', await menuLabels(app))
  check('우클릭 메뉴에 "선택한 내용 번역"', (await clickMenu(app, '선택한 내용 번역')) === 'ok')
  await sleep(500)
  await shot(app, 'selection-loading.png')
  await sleep(9000)
  await shot(app, 'selection-done.png')
  // the popup lives in a closed shadow root; its host is the only element we add
  const hosts = await tab(app, `[...document.documentElement.children].filter(e => e.getAttribute('translate') === 'no').length`)
  check('선택 번역 팝업 표시(페이지에 팝업 호스트 1개)', hosts === 1, String(hosts))
  await contextMenu(app, { selectionText: 'secret', isEditable: true, formControlType: 'input-password' })
  check('비밀번호/입력창 우클릭: 번역 메뉴 없음', (await app.evaluate(() => globalThis.__menus.length)) === 0)

  // ---- target language ----
  await ui.click('.translate-more')
  console.log('toolbar menu:', await menuLabels(app))
  check('▾ 메뉴에서 번역할 언어 → 영어', (await clickMenu(app, '영어')) === 'ok')
  await sleep(400)
  check('대상 언어 저장', JSON.parse(readFileSync(join(userData, 'translate.json'), 'utf8')).target === 'en')
  await go(ui, '/en')
  check('대상=영어: 영어 페이지에서 버튼 숨김', (await toolbarText(ui)) === null, String(await toolbarText(ui)))
  await go(ui, '/ko')
  check('대상=영어: 한국어 페이지에서 버튼 표시', ((await toolbarText(ui)) ?? '').includes('번역'), String(await toolbarText(ui)))
} catch (err) {
  console.error(err)
  check('예외 없이 진행', false, String(err))
} finally {
  await app.close()
}

// ---- persistence across restart ----
;({ app, ui } = await launch())
try {
  await go(ui, '/ko')
  check('재시작 후에도 대상 언어(영어) 유지', ((await toolbarText(ui)) ?? '').includes('번역'), String(await toolbarText(ui)))
  await go(ui, '/en')
  check('재시작 후 영어 페이지 버튼 숨김', (await toolbarText(ui)) === null)
  // ---- Codex as the panel's agent ----
  if (process.env.TRY_CODEX) {
    await ui.evaluate(() => window.translate.setAgent('codex'))
    await go(ui, '/ja')
    await ui.click('.translate-main')
    const d = await app.evaluate(() => globalThis.__dialogs)
    check('Codex: 처음엔 Codex용 안내 다시 표시', d.some((x) => x.includes('Codex')))
    const ok = await waitFor(async () => ((await toolbarText(ui)) ?? '').includes('원문 보기') || ((await toolbarText(ui)) ?? '').includes('못'), 180000)
    const jt = await tab(app, `document.querySelector('p').textContent`)
    check('Codex로 페이지 번역(영어)', !!ok && /[a-z]{3}/i.test(jt) && !/[぀-ヿ]/.test(jt), `${await toolbarText(ui)} | ${jt}`)
  }
} catch (err) {
  console.error(err)
  check('재시작 테스트 예외 없음', false, String(err))
} finally {
  await app.close()
  server.kill()
}
writeFileSync(join(OUT, 'results.json'), JSON.stringify(results, null, 1))
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`)
