// npm run build && node test/panel-dock/e2e.mjs
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { fakeCliEnv } from '../fakeCli.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const work = mkdtempSync(join(tmpdir(), 'ppb-panel-dock-'))
const profile = join(work, 'profile')
mkdirSync(profile)
writeFileSync(join(profile, 'commands.json'), JSON.stringify({
  version: 1,
  commands: [{ name: 'dock', prompt: 'Expand dock command' }]
}))
const fakeClaude = join(work, 'claude')
writeFileSync(fakeClaude, `#!/bin/sh
while IFS= read -r request; do
  echo '{"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"Dock regression answer"}}}'
  echo '{"type":"result","subtype":"success"}'
done
`, { mode: 0o755 })

const server = createServer((request, response) => {
  if (request.url === '/download') {
    response.writeHead(200, { 'Content-Disposition': 'attachment; filename="dock.txt"' })
    response.write('Dock download fixture')
    setTimeout(() => response.end(' complete'), 500)
    return
  }
  response.setHeader('Content-Type', 'text/html; charset=utf-8')
  response.end(`<!doctype html><html lang="ja"><title>Dock fixture</title><body>
    <p>${'これはページ翻訳をテストするための日本語の文章です。'.repeat(25)}</p>
    <button onclick="document.documentElement.requestFullscreen()">Fullscreen</button></body></html>`)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const base = `http://127.0.0.1:${server.address().port}`
const sides = { left: '왼쪽에 두기', right: '오른쪽에 두기', top: '위에 두기', bottom: '아래에 두기' }
let app
let ui
let windowId

async function launch() {
  // The checks below read Korean UI text: pin the UI language.
  const env = { ...process.env, ...fakeCliEnv({ claude: fakeClaude }), PPB_LANGUAGE: 'ko' }
  delete env.ELECTRON_RENDERER_URL
  app = await electron.launch({ executablePath: electronPath, args: [root, `--user-data-dir=${profile}`], cwd: root, env })
  // Playwright drags with CDP input, which has no OS-level button state. If the real cursor moves
  // during a run (someone using the machine), macOS still delivers a mouseMove/mouseLeave to the
  // window with no button down; Chromium treats it as a release and drops the drag's pointer
  // capture mid-way. Drop those OS events: CDP never sends enter/leave, its moves have no
  // movement delta, and while it holds a button its moves carry that button.
  await app.evaluate(({ app, BrowserWindow }) => {
    const ignoreRealCursor = (win) => {
      let pressed = false
      win.webContents.on('before-mouse-event', (event, input) => {
        if (input.type === 'mouseEnter' || input.type === 'mouseLeave' || input.movementX || input.movementY ||
            (pressed && input.button === 'none')) return event.preventDefault()
        if (input.type === 'mouseDown') pressed = true
        else if (input.type === 'mouseUp') pressed = false
      })
    }
    BrowserWindow.getAllWindows().forEach(ignoreRealCursor)
    app.on('browser-window-created', (_event, win) => ignoreRealCursor(win))
  })
  await setUi(await app.firstWindow())
  await app.evaluate(({ session }, path) => {
    session.defaultSession.on('will-download', (_event, item) => item.setSavePath(path))
  }, join(work, 'dock.txt'))
}

async function setUi(page) {
  ui = page
  ui.setDefaultTimeout(7000)
  windowId = await (await app.browserWindow(ui)).evaluate((win) => win.id)
  await ui.getByRole('button', { name: 'AI 패널 위치' }).waitFor()
}

async function until(check, label) {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    if (await check()) return
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  assert.fail(label)
}

const bounds = (id = windowId) => app.evaluate(({ BrowserWindow }, id) => {
  const win = BrowserWindow.fromId(id)
  return win.contentView.children.findLast((view) => view.webContents && view.webContents.id !== win.webContents.id)?.getBounds()
}, id)

async function geometry() {
  const expected = await ui.locator('.content').evaluate((el) => {
    const rect = el.getBoundingClientRect()
    const x = Math.round(rect.left)
    const y = Math.round(rect.top)
    return { x, y, width: Math.round(rect.right) - x, height: Math.round(rect.bottom) - y }
  })
  await until(async () => JSON.stringify(await bounds()) === JSON.stringify(expected), `Native bounds must match ${JSON.stringify(expected)}`)
  const main = await ui.locator('.main').boundingBox()
  const panel = await ui.locator('.sidebar-slot').boundingBox()
  const page = await ui.locator('.content').boundingBox()
  const side = await ui.locator('.main').getAttribute('data-dock')
  if (side === 'left' || side === 'right') {
    assert.equal(page.width + panel.width, main.width)
    assert.equal(page.x, side === 'left' ? panel.x + panel.width : main.x)
    assert.equal(page.y, main.y)
    assert.equal(page.height, main.height)
  } else {
    assert.equal(page.height + panel.height, main.height)
    assert.equal(page.y, side === 'top' ? panel.y + panel.height : main.y)
    assert.equal(page.x, main.x)
    assert.equal(page.width, main.width)
  }
}

const hidden = () => until(async () => (await bounds())?.width === 0, 'Native page must be hidden')
const grip = () => ui.getByRole('button', { name: 'AI 패널 위치' })
const separator = () => ui.getByRole('separator')
const currentSize = async () => Number(await separator().getAttribute('aria-valuenow'))

async function choose(side) {
  await grip().click()
  await ui.getByRole('button', { name: sides[side] }).click()
  await ui.locator(`.main[data-dock="${side}"]`).waitFor()
  await geometry()
}

async function point(locator) {
  const { x, y, width, height } = await locator.boundingBox()
  return { x: x + width / 2, y: y + height / 2 }
}

async function dragTo(side, { cancel = false, fast = false } = {}) {
  const main = ui.locator('.main')
  const previous = await main.getAttribute('data-dock')
  const start = await point(grip())
  const { x, y, width, height } = await main.boundingBox()
  const end = {
    x: x + width * (side === 'left' ? 0.05 : side === 'right' ? 0.95 : 0.5),
    y: y + height * (side === 'top' ? 0.05 : side === 'bottom' ? 0.95 : 0.5)
  }
  const preview = ui.locator('.panel-dock-preview')
  const status = ui.locator('.panel-dock-status')
  await ui.mouse.move(start.x, start.y)
  await ui.mouse.down()
  if (!fast) {
    await ui.mouse.move(start.x + 8, start.y)
    await hidden()
    await ui.mouse.move(end.x, end.y, { steps: 12 })
    await ui.waitForFunction((label) => document.querySelector('.panel-dock-status').textContent.trim() === label,
      side ? sides[side] : '현재 위치 유지')
    assert.equal(await ui.locator('.panel-dock-target').count(), 0)
    assert.equal(await preview.count(), side ? 1 : 0)
    if (side) {
      assert.equal(await preview.locator('.panel-dock-placement').count(), 1)
      await preview.locator(`.panel-dock-placement[data-edge="${side}"]`).waitFor()
    }
  } else {
    await ui.mouse.move(end.x, end.y)
  }
  const rectangle = !fast && side ? await preview.locator('.panel-dock-placement').boundingBox() : null
  if (cancel) {
    await ui.keyboard.press('Escape')
    await preview.waitFor({ state: 'detached' })
    await geometry()
  }
  await ui.mouse.up()
  await preview.waitFor({ state: 'detached' })
  assert.equal((await status.textContent()).trim(), '')
  await ui.locator(`.main[data-dock="${cancel || !side ? previous : side}"]`).waitFor()
  if (!cancel && rectangle) assert.deepEqual(await ui.locator('.sidebar-slot').boundingBox(), rectangle)
  await geometry()
}

async function resizeBy(side, amount) {
  const p = await point(separator())
  const horizontal = side === 'left' || side === 'right'
  const sign = side === 'left' || side === 'top' ? 1 : -1
  await ui.mouse.move(p.x, p.y)
  await ui.mouse.down()
  await ui.mouse.move(horizontal ? p.x + amount * sign : p.x, horizontal ? p.y : p.y + amount * sign, { steps: 8 })
  await ui.mouse.up()
  await geometry()
}

async function menuCommand(label) {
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
  }, { id: windowId, label })
}

async function pageAction(code) {
  return app.evaluate(({ BrowserWindow }, { id, code }) => {
    const win = BrowserWindow.fromId(id)
    return win.contentView.children.findLast((view) => view.webContents && view.webContents.id !== win.webContents.id)
      .webContents.executeJavaScript(code, true)
  }, { id: windowId, code })
}

try {
  await launch()
  await geometry()
  const expectedSizes = {}
  for (const side of ['left', 'top', 'bottom', 'right']) await dragTo(side)
  await dragTo(null)
  await dragTo('left', { cancel: true })
  await dragTo('bottom', { fast: true })
  console.log('PASS four previews without target boxes, center no-op, fast drop, native hide/restore, announcements and Escape')
  for (const [index, side] of Object.keys(sides).entries()) {
    await choose(side)
    const min = Number(await separator().getAttribute('aria-valuemin'))
    const max = Number(await separator().getAttribute('aria-valuemax'))
    await resizeBy(side, -1000)
    assert.equal(await currentSize(), min)
    await resizeBy(side, 1500)
    assert.equal(await currentSize(), max)
    await separator().dblclick()
    const preferred = await currentSize() + 24 + index * 16
    await resizeBy(side, 24 + index * 16)
    assert.equal(await currentSize(), preferred)
    expectedSizes[side] = preferred
  }
  for (const side of Object.keys(sides)) {
    await choose(side)
    assert.equal(await currentSize(), expectedSizes[side])
  }
  for (const side of Object.keys(sides)) {
    await dragTo(side)
    assert.equal(await currentSize(), expectedSizes[side])
  }
  console.log('PASS menu docking, drag resize, limits, double-click reset and four independent sizes')
  await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).setSize(640, 400), windowId)
  await until(async () => await currentSize() < expectedSizes.bottom, 'Small window clamps size')
  await geometry()
  await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).setSize(1400, 900), windowId)
  await until(async () => await currentSize() === expectedSizes.bottom, 'Larger window restores preferred size')
  await geometry()

  await ui.evaluate(async (url) => {
    const { activeId } = await window.browser.tabs.getState()
    await window.browser.tabs.navigate(activeId, url)
  }, base)
  await ui.getByRole('group', { name: '페이지 번역' }).waitFor()
  await ui.evaluate(async (url) => {
    const { activeId } = await window.browser.tabs.getState()
    await window.browser.bookmarks.createFolder('Dock folder')
    await window.browser.bookmarks.toggle(activeId)
    const nodes = await window.browser.bookmarks.list()
    await window.browser.bookmarks.move(nodes.find((node) => node.url === url + '/').id, nodes.find((node) => node.title === 'Dock folder').id, null)
    await window.browser.tabs.create(url + '/second')
    await window.browser.tabs.activate(activeId)
  }, base)
  await app.evaluate(({ Menu }) => {
    const build = Menu.buildFromTemplate
    globalThis.translationMenus = 0
    Menu.buildFromTemplate = (template) => {
      if (template[0]?.label === '보이는 영역 캡처') return { popup: () => template[0].click() }
      if (template.some((item) => item.label?.includes('페이지를') && item.label?.includes('번역'))) {
        return { popup: ({ callback }) => { globalThis.translationMenus++; callback() } }
      }
      return build.call(Menu, template)
    }
  })
  await pageAction(`location.href = ${JSON.stringify(base + '/download')}`)
  const downloadBar = ui.locator('.dl-bar').filter({ hasText: '다운로드 완료' })
  await downloadBar.waitFor()
  await downloadBar.hover()
  await geometry()
  await choose('top')
  await downloadBar.waitFor()
  await downloadBar.getByRole('button', { name: '닫기' }).click()
  await geometry()
  console.log('PASS window resizing and download completion row above the dock')

  for (const [index, side] of Object.keys(sides).entries()) {
    await choose(side)
    const editor = ui.locator('.composer textarea')
    await editor.fill('/dock')
    await ui.getByRole('option').filter({ hasText: '/dock' }).click()
    assert.equal(await editor.inputValue(), 'Expand dock command')
    await ui.getByRole('button', { name: '+ 탭', exact: true }).click()
    await ui.getByRole('listbox', { name: '함께 보낼 탭' }).getByRole('option').first().click()
    assert.equal(await ui.locator('.context-chip.added').count(), 1)
    await ui.locator('.context-chip.added').click()
    await editor.fill(`Draft ${side}`)
    await ui.getByRole('button', { name: 'AI 패널', exact: true }).click()
    await geometry()
    await ui.getByRole('button', { name: 'AI 패널', exact: true }).click()
    assert.equal(await editor.inputValue(), `Draft ${side}`)
    const answers = ui.getByText('Dock regression answer', { exact: true })
    const previousAnswers = await answers.count()
    await editor.press('Enter')
    await ui.locator('.messages').getByText(`Draft ${side}`, { exact: false }).last().waitFor()
    await until(async () => await answers.count() === previousAnswers + 1, 'Fixture CLI response is visible')

    await app.evaluate(({ BrowserWindow }, id) => {
      BrowserWindow.fromId(id).webContents.send('ai:confirm', {
        id: 'dock-confirm', agent: 'claude', kind: 'submit', title: 'Dock confirmation', reason: 'Fixture'
      })
    }, windowId)
    await ui.getByRole('alertdialog').waitFor()
    await ui.getByRole('alertdialog').getByRole('button', { name: '허용', exact: false }).first().click()
    await ui.getByRole('alertdialog').waitFor({ state: 'detached' })
    await geometry()

    await ui.getByRole('button', { name: 'Dock folder' }).click()
    await ui.locator('.bookmark-menu').waitFor()
    await ui.locator('.page-cover').waitFor()
    await hidden()
    await ui.keyboard.press('Escape')
    await ui.locator('.bookmark-menu').waitFor({ state: 'detached' })
    await geometry()

    for (const [command, dialog] of [
      ['전체 방문 기록 보기', '방문 기록'],
      ['다운로드 보기', '다운로드'],
      ['비밀번호 관리자...', '비밀번호 관리자']
    ]) {
      await menuCommand(command)
      const overlay = ui.getByRole('dialog', { name: dialog, exact: true })
      await overlay.waitFor()
      await hidden()
      await overlay.getByRole('button', { name: '닫기', exact: true }).click()
      await geometry()
    }
    await ui.getByRole('button', { name: '번역 메뉴' }).click()
    await until(async () => await app.evaluate(() => globalThis.translationMenus) === index + 1, 'Translation menu opens')

    await ui.getByRole('button', { name: '캡처', exact: true }).click()
    const capture = ui.getByRole('dialog', { name: '캡처 미리보기' })
    await capture.waitFor()
    await hidden()
    await capture.getByRole('button', { name: 'AI에게 묻기' }).click()
    await ui.locator('.attachment-chip').waitFor()
    await ui.locator('.attachment-x').click()
    await geometry()
  }
  console.log('PASS four docks with bookmarks, translation control, overlays, capture and attachments, commands, chat, confirmations and collapse')

  await choose('top')
  await pageAction('document.documentElement.requestFullscreen()')
  await until(async () => (await bounds())?.y === 0, 'Fullscreen covers chrome')
  await pageAction('document.exitFullscreen()')
  await geometry()
  const incognito = app.waitForEvent('window')
  await menuCommand('새 시크릿 창')
  const privateUi = await incognito
  await privateUi.locator('.toolbar').waitFor()
  assert.equal(await privateUi.locator('.sidebar').count(), 0)
  assert.equal(await privateUi.locator('.main').getAttribute('data-dock'), null)
  console.log('PASS fullscreen restore and incognito isolation')

  await app.evaluate(async ({ app, BrowserWindow }, id) => {
    const win = BrowserWindow.fromId(id)
    const closed = new Promise((resolve) => win.once('closed', resolve))
    win.close()
    await closed
    app.emit('activate')
  }, windowId)
  const findReopened = () => app.windows().find((page) => page !== privateUi && page !== ui && page.url().endsWith('/index.html'))
  await until(findReopened, 'Regular window reopens')
  await setUi(findReopened())
  await ui.locator('.main[data-dock="top"]').waitFor()
  assert.equal(await currentSize(), expectedSizes.top)
  await geometry()

  await app.close()
  await launch()
  await ui.locator('.main[data-dock="top"]').waitFor()
  assert.equal(await currentSize(), expectedSizes.top)
  for (const side of Object.keys(sides)) {
    await choose(side)
    assert.equal(await currentSize(), expectedSizes[side])
  }
  console.log('PASS new regular window and restart restore placement and all sizes')
} finally {
  await app?.close()
  server.close()
  rmSync(work, { recursive: true, force: true })
}
