// End-to-end check of the download history in the real app (Playwright + Electron).
//
//   npm run build && node test/downloads/e2e.mjs
//
// Uses a throwaway profile (--user-data-dir) and download folder, and starts test/downloads/server.mjs
// itself. The save dialog is answered by a test hook; shell.openPath / showItemInFolder and the
// confirmation box are replaced with recorders, so nothing is really opened.
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'
import { fakeCliEnv } from '../fakeCli.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '../..')
const PORT = 8767
const BASE = `http://localhost:${PORT}`
const work = mkdtempSync(join(tmpdir(), 'ppb-dl-e2e-'))
const profile = join(work, 'profile')
const downloadsDir = join(work, 'downloads')
mkdirSync(downloadsDir, { recursive: true })

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok: !!ok })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`)
}

const server = spawn(process.execPath, [join(root, 'test/downloads/server.mjs')], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: 'ignore'
})
await new Promise((r) => setTimeout(r, 500))

async function launch() {
  // The checks below read Korean UI text: pin the UI language.
  const env = { ...process.env, ...fakeCliEnv(), PPB_LANGUAGE: 'ko' }
  delete env.ELECTRON_RENDERER_URL
  const app = await electron.launch({ args: [root, `--user-data-dir=${profile}`], cwd: root, env })
  await app.evaluate(({ session, dialog, shell }, dir) => {
    globalThis.__calls = { open: [], reveal: [], box: [] }
    globalThis.__boxAnswer = 0
    // Stands in for the user answering the save dialog.
    session.defaultSession.on('will-download', (_e, item) => item.setSavePath(`${dir}/${item.getFilename()}`))
    shell.openPath = async (p) => (globalThis.__calls.open.push(p), '')
    shell.showItemInFolder = (p) => void globalThis.__calls.reveal.push(p)
    dialog.showMessageBox = async (...args) => {
      const o = args.length > 1 ? args[1] : args[0]
      globalThis.__calls.box.push(o.message)
      return { response: globalThis.__boxAnswer }
    }
  }, downloadsDir)
  const ui = await app.firstWindow()
  await ui.waitForFunction(() => !!window.browser?.downloads)
  await ui.waitForFunction(async () => (await window.browser.tabs.getState()).activeId !== null)
  return { app, ui }
}

const calls = (app) => app.evaluate(() => globalThis.__calls)
const resetCalls = (app) => app.evaluate(() => (globalThis.__calls = { open: [], reveal: [], box: [] }))
const setBox = (app, n) => app.evaluate((_e, n) => (globalThis.__boxAnswer = n), n)
const list = (ui) => ui.evaluate(() => window.browser.downloads.list())
const dl = (ui, method, ...args) => ui.evaluate(([m, a]) => window.browser.downloads[m](...a), [method, args])
const navigate = (ui, url) =>
  ui.evaluate(async (u) => {
    const s = await window.browser.tabs.getState()
    await window.browser.tabs.navigate(s.activeId, u)
  }, url)

async function waitFor(ui, pred, ms = 20000, label = 'condition') {
  const end = Date.now() + ms
  while (Date.now() < end) {
    const entries = await list(ui)
    const hit = pred(entries)
    if (hit) return hit
    await new Promise((r) => setTimeout(r, 100))
  }
  throw new Error(`timed out waiting for ${label}: ${JSON.stringify((await list(ui)).slice(0, 3))}`)
}

const clickMenu = (app, label) =>
  app.evaluate(({ Menu, BrowserWindow }, label) => {
    const walk = (items) => {
      for (const item of items) {
        if (item.label === label) return item
        const found = item.submenu && walk(item.submenu.items)
        if (found) return found
      }
    }
    const item = walk(Menu.getApplicationMenu().items)
    item.click(undefined, BrowserWindow.getAllWindows()[0])
    return item.accelerator
  }, label)

const pageViewBounds = (app) =>
  app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.map((v) => v.getBounds()))

try {
  let { app, ui } = await launch()

  // ---- 1. small file: recorded with name, URL, path, size, times ----
  await navigate(ui, `${BASE}/small.txt`)
  const small = await waitFor(ui, (l) => l.find((e) => e.fileName === 'small.txt' && e.state === 'completed'), 10000, 'small.txt')
  check('완료 기록: 파일명·URL·경로·크기·시각', small.url === `${BASE}/small.txt` && small.savePath === join(downloadsDir, 'small.txt') && small.totalBytes > 0 && small.receivedBytes === small.totalBytes && small.endedAt >= small.startedAt, `${small.receivedBytes} B`)
  check('완료 항목 exists=true', small.exists === true && existsSync(small.savePath))
  await ui.waitForSelector('.dl-bar', { timeout: 3000 })
  check('완료 알림 막대 표시 (열기/폴더에서 보기)', (await ui.textContent('.dl-bar')).includes('다운로드 완료') && (await ui.$$('.dl-bar button')).length >= 3)

  // ---- 2. slow file: progress, toolbar indicator, done ----
  await navigate(ui, `${BASE}/slow.bin`)
  const mid = await waitFor(ui, (l) => l.find((e) => e.fileName === 'slow.bin' && e.state === 'progressing' && e.receivedBytes > 0), 10000, 'slow progress')
  check('진행 중: 받은 크기/전체 크기', mid.receivedBytes > 0 && mid.receivedBytes < mid.totalBytes && mid.totalBytes === 2 * 1024 * 1024, `${mid.receivedBytes}/${mid.totalBytes}`)
  check('툴바 진행 표시', !!(await ui.$('.dl-button.active')))
  await clickMenu(app, '다운로드 보기')
  await ui.waitForSelector('.dl-dialog', { timeout: 3000 })
  check('진행 중 항목: 진행률 막대와 취소 버튼', !!(await ui.$('.dl-row[data-state="progressing"] .dl-progress')) && (await ui.textContent('.dl-row[data-state="progressing"] .dl-actions')).includes('취소'))
  const bounds = await pageViewBounds(app)
  check('다운로드 화면이 페이지 뷰에 가려지지 않음 (페이지 뷰 0 크기)', bounds.every((b) => b.width === 0 && b.height === 0), JSON.stringify(bounds))
  await ui.screenshot({ path: join(work, 'panel-progress.png') })
  await ui.keyboard.press('Escape')
  const slowDone = await waitFor(ui, (l) => l.find((e) => e.id === mid.id && e.state === 'completed'), 20000, 'slow done')
  check('느린 파일 완료', slowDone.receivedBytes === 2 * 1024 * 1024)

  // ---- 3. cancel from the panel ----
  await navigate(ui, `${BASE}/slow.bin`)
  const second = await waitFor(ui, (l) => l.find((e) => e.fileName.startsWith('slow') && e.state === 'progressing' && e.receivedBytes > 0), 10000, 'second slow')
  await clickMenu(app, '다운로드 보기')
  await ui.click('.dl-row[data-state="progressing"] .dl-actions button:has-text("취소")')
  const cancelled = await waitFor(ui, (l) => l.find((e) => e.id === second.id && e.state === 'cancelled'), 5000, 'cancel')
  check('취소: 상태 cancelled, 다시 시도 가능', cancelled.canRetry === true)
  await ui.keyboard.press('Escape')

  // ---- 4. failure and retry ----
  await navigate(ui, `${BASE}/broken.bin`)
  const broken = await waitFor(ui, (l) => l.find((e) => e.fileName === 'broken.bin' && e.state === 'interrupted'), 15000, 'broken')
  check('실패: 상태 interrupted, 다시 시도 가능', broken.canRetry === true)
  check('실패 알림 막대', (await ui.textContent('.dl-bar').catch(() => '')).includes('다운로드 실패'))
  // The test server keeps failing for 4 s after the first try.
  await new Promise((r) => setTimeout(r, Math.max(0, broken.startedAt + 4500 - Date.now())))
  await dl(ui, 'retry', broken.id)
  const retried = await waitFor(ui, (l) => l.find((e) => e.fileName.startsWith('broken') && e.state === 'completed'), 15000, 'retry')
  const afterRetry = await list(ui)
  check('다시 시도: 이어 받거나 새로 받아 완료, 실패 항목은 남지 않음', retried.receivedBytes === 512 * 1024 && !afterRetry.some((e) => e.fileName.startsWith('broken') && e.state === 'interrupted'), retried.id === broken.id ? '이어 받기' : '새로 받기')

  // ---- 5. open / reveal / executable confirmation ----
  await resetCalls(app)
  check('열기(일반 파일): 확인 없이 openPath 호출', (await dl(ui, 'open', small.id)) === 'opened')
  let c = await calls(app)
  check('  openPath 경로가 기록의 경로', c.open.length === 1 && c.open[0] === small.savePath && c.box.length === 0)
  check('폴더에서 보기: showItemInFolder 호출', (await dl(ui, 'reveal', small.id)) === true && (await calls(app)).reveal[0] === small.savePath)

  await navigate(ui, `${BASE}/run.sh`)
  const sh = await waitFor(ui, (l) => l.find((e) => e.fileName === 'run.sh' && e.state === 'completed'), 10000, 'run.sh')
  check('실행형 파일 표시 (executable)', sh.executable === true)
  await resetCalls(app)
  await setBox(app, 0)
  const refused = await dl(ui, 'open', sh.id)
  c = await calls(app)
  check('실행형 열기 → 확인창, 취소하면 열지 않음', refused === 'cancelled' && c.box.length === 1 && c.open.length === 0, c.box[0])
  await setBox(app, 1)
  const accepted = await dl(ui, 'open', sh.id)
  c = await calls(app)
  check('실행형 열기 → 확인창에서 열기 선택 시 열림', accepted === 'opened' && c.open.length === 1 && c.open[0] === sh.savePath)

  // ---- 6. ids only: renderer paths and unknown ids open nothing ----
  await resetCalls(app)
  const byPath = await dl(ui, 'open', small.savePath)
  const unknown = await dl(ui, 'open', 'no-such-id')
  const notString = await ui.evaluate(() => window.browser.downloads.open({ id: 1 }))
  c = await calls(app)
  check('경로·알 수 없는 ID·문자열 아닌 값으로는 열리지 않음', byPath === 'missing' && unknown === 'missing' && notString === 'missing' && c.open.length === 0)

  // ---- 7. file deleted on disk → 파일 없음 ----
  rmSync(small.savePath)
  const gone = (await list(ui)).find((e) => e.id === small.id)
  check('파일 삭제 후 exists=false', gone.exists === false)
  await resetCalls(app)
  check('파일 없음 → 열기 결과 missing, openPath 호출 없음', (await dl(ui, 'open', small.id)) === 'missing' && (await calls(app)).open.length === 0)
  await clickMenu(app, '다운로드 보기')
  await ui.waitForSelector('.dl-dialog')
  const row = ui.locator('.dl-row', { has: ui.locator('.dl-name.missing') }).first()
  check('화면: "파일 없음" 표시, 열기·폴더에서 보기 비활성', (await row.textContent()).includes('파일 없음') && (await row.locator('button:has-text("열기")').isDisabled()) && (await row.locator('button:has-text("폴더에서 보기")').isDisabled()))
  await ui.screenshot({ path: join(work, 'panel-done.png') })

  // ---- 8. remove one ----
  await row.locator('button[aria-label="목록에서 제거"]').click()
  await waitFor(ui, (l) => !l.some((e) => e.id === small.id), 3000, 'remove')
  check('목록에서 제거', true)
  await ui.keyboard.press('Escape')

  // ---- 9. restart keeps the history ----
  const before = (await list(ui)).map((e) => e.id)
  await app.close()
  ;({ app, ui } = await launch())
  const after = (await list(ui)).map((e) => e.id)
  check('재시작 후 기록 유지', before.length > 0 && JSON.stringify(before) === JSON.stringify(after), `${after.length}개`)
  check('기록 파일 <userData>/downloads.json', existsSync(join(profile, 'downloads.json')))
  const accel = await clickMenu(app, '다운로드 보기')
  check('메뉴 "다운로드 보기" 단축키 CmdOrCtrl+Shift+J', accel === 'CmdOrCtrl+Shift+J')
  await ui.waitForSelector('.dl-dialog')

  // ---- 9b. one dialog at a time (방문 기록, 비밀번호 관리자, 다운로드) ----
  const dialogs = () => ui.$$eval('.pw-overlay [role="dialog"]', (els) => els.map((e) => e.getAttribute('aria-label')))
  await clickMenu(app, '전체 방문 기록 보기')
  await ui.waitForSelector('.history-dialog')
  check('다운로드 화면 위에서 방문 기록 열기 → 방문 기록만', JSON.stringify(await dialogs()) === '["방문 기록"]', JSON.stringify(await dialogs()))
  await clickMenu(app, '다운로드 보기')
  await ui.waitForSelector('.dl-dialog')
  check('방문 기록 위에서 다운로드 열기 → 다운로드만', JSON.stringify(await dialogs()) === '["다운로드"]', JSON.stringify(await dialogs()))
  await clickMenu(app, '비밀번호 관리자...')
  await ui.waitForSelector('[aria-label="비밀번호 관리자"]')
  check('다운로드 위에서 비밀번호 관리자 열기 → 비밀번호 관리자만', JSON.stringify(await dialogs()) === '["비밀번호 관리자"]', JSON.stringify(await dialogs()))
  await clickMenu(app, '다운로드 보기')
  await ui.waitForSelector('.dl-dialog')
  check('비밀번호 관리자 위에서 다운로드 열기 → 다운로드만', JSON.stringify(await dialogs()) === '["다운로드"]', JSON.stringify(await dialogs()))
  await ui.keyboard.press('Escape')
  await ui.waitForTimeout(200)
  check('Esc 한 번에 모두 닫힘', (await dialogs()).length === 0)
  const shown = await pageViewBounds(app)
  check('닫은 뒤 페이지 뷰 복귀', shown.some((b) => b.width > 0 && b.height > 0), JSON.stringify(shown))

  // ---- 9c. an open bookmark folder closes when the downloads dialog opens ----
  await navigate(ui, `${BASE}/`)
  await ui.waitForTimeout(800)
  await ui.evaluate(async () => {
    const tabId = (await window.browser.tabs.getState()).activeId
    await window.browser.bookmarks.toggle(tabId)
    await window.browser.bookmarks.createFolder('폴더A', null)
    const nodes = await window.browser.bookmarks.list()
    await window.browser.bookmarks.move(nodes.find((n) => n.url).id, nodes.find((n) => !n.url).id, null)
  })
  await ui.waitForTimeout(500)
  await ui.locator('[data-folder-id]').first().click()
  await ui.waitForSelector('.bookmark-menu')
  await clickMenu(app, '다운로드 보기')
  await ui.waitForSelector('.dl-dialog')
  await ui.waitForTimeout(300)
  check('북마크 폴더 드롭다운이 열린 채 다운로드 열기 → 드롭다운 닫힘', (await ui.locator('.bookmark-menu').count()) === 0 && (await ui.locator('.page-cover').count()) === 0)
  await ui.keyboard.press('Escape')
  await ui.waitForTimeout(300)
  const back = await pageViewBounds(app)
  check('  Esc 한 번에 닫히고 페이지 뷰 복귀', (await dialogs()).length === 0 && back.some((b) => b.width > 0), JSON.stringify(back))

  // ---- 10. clear all: list only; files stay ----
  const files = (await list(ui)).filter((e) => e.exists).map((e) => e.savePath)
  await dl(ui, 'clear')
  check('전체 지우기: 목록 비움, 디스크 파일은 그대로', (await list(ui)).length === 0 && files.length > 0 && files.every((f) => existsSync(f)), `${files.length}개 파일 유지`)
  await app.close()

  // ---- 11. tampered downloads.json ----
  const file = join(profile, 'downloads.json')
  const base = { fileName: 'x', url: 'https://example.com/x', totalBytes: 1, receivedBytes: 1, startedAt: 1, endedAt: 2, state: 'completed' }
  const tampered = [
    { ...base, id: 'dotdot', savePath: '/etc/../etc/hosts' },
    { ...base, id: 'relative', savePath: 'etc/hosts' },
    { ...base, id: 'folder', savePath: '/Applications' },
    { ...base, id: 'nul', savePath: '/etc/hosts\u0000.txt' },
    { ...base, id: 'binls', savePath: '/bin/ls', fileName: 'ls' },
    { ...base, id: 'badtype', savePath: 42 },
    { ...base, id: 'badstate', savePath: '/etc/hosts', state: 'evil' },
    { ...base, id: 'js-url', savePath: '/nope', url: 'javascript:alert(1)', state: 'interrupted' },
    'garbage',
    null,
    ...Array.from({ length: 400 }, (_, i) => ({ ...base, id: `bulk${i}`, savePath: '/nonexistent/file' }))
  ]
  writeFileSync(file, JSON.stringify({ version: 1, entries: tampered }))
  ;({ app, ui } = await launch())
  const loaded = await list(ui)
  const by = (id) => loaded.find((e) => e.id === id)
  check('변조: 정규화 안 된·상대·폴더·제어문자 경로는 파일 없음', ['dotdot', 'relative', 'folder', 'nul'].every((id) => by(id) && by(id).exists === false))
  check('변조: 형식이 틀린 항목은 버림', !by('badtype') && !by('badstate') && loaded.every((e) => typeof e.savePath === 'string'))
  check('변조: http(s) 아닌 URL은 다시 시도 불가', by('js-url') && by('js-url').canRetry === false)
  check('기록 개수 상한 300', loaded.length === 300, `${loaded.length}개`)
  await resetCalls(app)
  await setBox(app, 0)
  const r1 = await dl(ui, 'open', 'dotdot')
  const r2 = await dl(ui, 'open', 'folder')
  const r3 = await dl(ui, 'open', 'binls')
  c = await calls(app)
  check('변조된 경로는 열지 않고, 실행 파일(/bin/ls)은 확인창에서 막힘', r1 === 'missing' && r2 === 'missing' && r3 === 'cancelled' && c.open.length === 0 && c.box.length === 1)
  check('변조된 경로로 폴더에서 보기 불가', (await dl(ui, 'reveal', 'dotdot')) === false && (await calls(app)).reveal.length === 0)

  // ---- 12. limit holds when a download is added to a full list ----
  const oldest = loaded[loaded.length - 1].id
  await navigate(ui, `${BASE}/slow.bin`)
  const added = await waitFor(ui, (l) => l.find((e) => e.state === 'progressing' && e.receivedBytes > 0), 10000, 'new download on full list')
  const full = await list(ui)
  check('300개가 찬 상태에서 새로 받아도 300개 (가장 오래된 완료 항목부터 정리)', full.length === 300 && full[0].id === added.id && !full.some((e) => e.id === oldest), `${full.length}개`)
  await dl(ui, 'cancel', added.id)
  await waitFor(ui, (l) => l.find((e) => e.id === added.id && e.state === 'cancelled'), 5000, 'cancel on full list')
  check('  취소 후에도 300개', (await list(ui)).length === 300)
  await app.close()
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  check('다시 저장된 파일에는 검증된 항목만', saved.entries.length === 300 && saved.entries.every((e) => typeof e.savePath === 'string'))
} catch (err) {
  check(`예외: ${err.message}`, false)
} finally {
  server.kill()
  const failed = results.filter((r) => !r.ok).length
  console.log(`\n${results.length - failed}/${results.length} passed. screenshots: ${work}`)
  process.exitCode = failed ? 1 : 0
}
