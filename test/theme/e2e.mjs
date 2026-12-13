// npm run build && node test/theme/e2e.mjs [artifact-directory]
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright'
import { fakeCliEnv } from '../fakeCli.mjs'

const repo = fileURLToPath(new URL('../../', import.meta.url))
const output = process.argv[2] ? resolve(process.argv[2]) : await mkdtemp(join(tmpdir(), 'ppb-theme-'))
await mkdir(output, { recursive: true })
const profile = await mkdtemp(join(tmpdir(), 'ppb-theme-profile-'))
const settingsPath = join(profile, 'settings.json')
await writeFile(settingsPath, JSON.stringify({ ai: { claude: { model: 'saved-model' } }, untouched: true }))
const server = createServer((_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.end('<!doctype html><html lang="en"><title>Theme fixture</title><body style="background:#daeefa;color:#232629"><h1>Theme fixture</h1><p>This is an English page to test translation controls.</p></body></html>')
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const url = `http://127.0.0.1:${server.address().port}/`
const apps = []
const fakeAgent = join(profile, 'claude')
const translation = '테마를 확인하는 번역문입니다.'
const reply = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify([translation]) })
await writeFile(fakeAgent, `#!/bin/sh
cat >/dev/null
printf '%s\\n' '${reply}'
`, { mode: 0o700 })
await writeFile(join(profile, 'translate.json'), JSON.stringify({ target: 'ko', consented: ['claude'] }))

async function launch() {
  const env = { ...process.env, PPB_LANGUAGE: 'ko', PPB_CLAUDE_MODEL: 'env-model', ...fakeCliEnv({ claude: fakeAgent }), PPB_AI_AGENT: 'claude' }
  delete env.ELECTRON_RENDERER_URL
  const app = await electron.launch({ args: [repo, `--user-data-dir=${profile}`], cwd: repo, env })
  apps.push(app)
  const ui = await app.firstWindow()
  await ui.locator('.tab.active').waitFor()
  return { app, ui }
}

function menu(app, label) {
  return app.evaluate(({ Menu, BrowserWindow, session }, label) => {
    const item = Menu.getApplicationMenu().items.flatMap((parent) => parent.submenu?.items ?? []).find((child) => child.label === label)
    if (!item) throw new Error(`Missing menu item ${label}`)
    const regular = BrowserWindow.getAllWindows().find((win) => win.webContents.session === session.defaultSession)
    regular.focus()
    item.click(undefined, regular)
  }, label)
}

async function themeIs(app, windows, base) {
  await Promise.all(windows.map((ui) => ui.waitForFunction((base) => document.documentElement.dataset.theme === base, base)))
  assert.equal(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource), base)
}

async function pageShot(app, name, filename, expected) {
  const image = await app.evaluate(async ({ webContents }, { filename, expected }) => {
    const wc = webContents.getAllWebContents().find((wc) => wc.getURL().endsWith(filename))
    if (!wc) throw new Error(`Cannot find ${filename}`)
    const observed = await wc.executeJavaScript(`new Promise((resolve) => {
      const until = Date.now() + 3000
      const poll = () => {
        const color = getComputedStyle(document.documentElement).backgroundColor
        const dark = matchMedia('(prefers-color-scheme: dark)').matches
        if (color === ${JSON.stringify(expected)} || Date.now() >= until) resolve({ color, dark, theme: document.documentElement.dataset.theme, scheme: getComputedStyle(document.documentElement).colorScheme })
        else setTimeout(poll, 50)
      }
      poll()
    })`)
    if (observed.color !== expected) throw new Error(`Expected ${expected}, got ${JSON.stringify(observed)}`)
    return (await wc.capturePage()).toPNG().toString('base64')
  }, { filename, expected })
  await writeFile(join(output, name), Buffer.from(image, 'base64'))
}

async function shot(ui, name) {
  await ui.screenshot({ path: join(output, name) })
}

const panelLabels = { left: '왼쪽에 두기', top: '위에 두기', right: '오른쪽에 두기' }

async function dockPanel(ui, side) {
  await ui.getByRole('button', { name: 'AI 패널 위치' }).click()
  await ui.getByRole('button', { name: panelLabels[side] }).click()
  await ui.locator(`.main[data-dock="${side}"]`).waitFor()
}

async function dockDragShot(ui, side, name) {
  const grip = ui.getByRole('button', { name: 'AI 패널 위치' })
  const { x, y, width, height } = await grip.boundingBox()
  const cx = x + width / 2
  const cy = y + height / 2
  await ui.mouse.move(cx, cy)
  await ui.mouse.down()
  await ui.mouse.move(cx + 8, cy)
  const target = ui.locator(`.panel-dock-placement[data-edge="${side}"]`)
  try {
    const main = await ui.locator('.main').boundingBox()
    await ui.mouse.move(main.x + main.width / 2, main.y + main.height * (side === 'top' ? 0.05 : 0.95), { steps: 8 })
    await target.waitFor()
    assert.equal(await ui.locator('.panel-dock-target').count(), 0)
    const colors = await target.evaluate((el) => {
      const style = getComputedStyle(el)
      const probe = document.createElement('span')
      probe.style.color = 'var(--accent)'
      probe.style.backgroundColor = 'var(--accent-soft)'
      el.append(probe)
      const tokens = getComputedStyle(probe)
      const result = { border: style.borderTopColor, fill: style.backgroundColor, accent: tokens.color, soft: tokens.backgroundColor }
      probe.remove()
      return result
    })
    assert.equal(colors.border, colors.accent)
    assert.equal(colors.fill, colors.soft)
    await shot(ui, name)
  } finally {
    await ui.keyboard.press('Escape')
    await ui.mouse.up()
  }
  await target.waitFor({ state: 'detached' })
}

async function closeDialog(ui) {
  await ui.keyboard.press('Escape')
  await ui.getByRole('dialog').waitFor({ state: 'hidden' })
}

try {
  let { app, ui } = await launch()
  await themeIs(app, [ui], 'light')
  const newPrivate = app.waitForEvent('window', { predicate: (window) => window !== ui })
  await menu(app, '새 시크릿 창')
  const privateUi = await newPrivate
  await privateUi.locator('.incognito-badge').waitFor()
  await privateUi.locator('.tab.active').waitFor()

  for (const base of ['light', 'dark']) {
    await menu(app, '테마…')
    const dialog = ui.getByRole('dialog', { name: '테마' })
    await dialog.waitFor()
    await dialog.getByLabel('기본 테마').selectOption(base)
    await themeIs(app, [ui, privateUi], base)
    assert.equal(await ui.evaluate(() => CSS.supports('color', 'contrast-color(#fff)')), true)
    await shot(ui, `${base}-settings.png`)
    await closeDialog(ui)
    await dockPanel(ui, 'left')
    await shot(ui, `${base}-panel-left.png`)
    await dockPanel(ui, 'top')
    await ui.getByRole('button', { name: 'AI 패널 위치' }).click()
    await ui.getByRole('button', { name: panelLabels.top }).waitFor()
    await shot(ui, `${base}-panel-top-menu.png`)
    await ui.keyboard.press('Escape')
    await dockDragShot(ui, 'bottom', `${base}-panel-top-drag-bottom.png`)
    await dockPanel(ui, 'right')
    await pageShot(app, `${base}-new-tab.png`, '/newtab.html', base === 'light' ? 'rgb(255, 255, 255)' : 'rgb(24, 26, 33)')
    await pageShot(app, `${base}-private-page.png`, '/incognito.html', base === 'light' ? 'rgb(36, 38, 49)' : 'rgb(32, 25, 47)')
    await shot(privateUi, `${base}-private-chrome.png`)
    const id = await ui.evaluate((url) => window.browser.tabs.create(url), url)
    await ui.getByRole('button', { name: '번역', exact: true }).waitFor()
    await ui.evaluate((id) => window.browser.bookmarks.toggle(id), id)
    await ui.locator('.bookmarks-bar .bookmark').waitFor()
    await app.evaluate(async ({ webContents }, url) => {
      const wc = webContents.getAllWebContents().find((wc) => wc.getURL() === url)
      const color = await wc.executeJavaScript('getComputedStyle(document.body).backgroundColor')
      if (color !== 'rgb(218, 238, 250)') throw new Error(`Page color changed to ${color}`)
    }, url)
    await shot(ui, `${base}-chrome-bookmarks-ai-translate.png`)
    const translated = await app.evaluate(async ({ Menu, webContents }, { url, translation }) => {
      const wc = webContents.getAllWebContents().find((wc) => wc.getURL() === url)
      const selected = await wc.executeJavaScript(`(() => {
        const range = document.createRange()
        range.selectNodeContents(document.querySelector('p'))
        getSelection().removeAllRanges()
        getSelection().addRange(range)
        return range.toString()
      })()`)
      // Select the actual context-menu action without a human operating the OS menu.
      const popup = Menu.prototype.popup
      try {
        Menu.prototype.popup = function () {
          this.items.find((item) => item.label.startsWith('선택한 내용 번역')).click()
        }
        wc.emit('context-menu', {}, { selectionText: selected, isEditable: false })
      } finally {
        Menu.prototype.popup = popup
      }
      await wc.executeJavaScript(`new Promise((resolve, reject) => {
        const until = Date.now() + 5000
        const poll = () => {
          const host = document.querySelector('html > div[translate="no"]')
          if (host?.getBoundingClientRect().height > 0) resolve()
          else if (Date.now() > until) reject(new Error('Missing translation popup'))
          else setTimeout(poll, 50)
        }
        poll()
      })`)
      // Inspect the existing closed shadow root through the test driver.
      wc.debugger.attach('1.3')
      try {
        await wc.debugger.sendCommand('DOM.enable')
        await wc.debugger.sendCommand('CSS.enable')
        for (let attempt = 0; attempt < 60; attempt++) {
          const { root } = await wc.debugger.sendCommand('DOM.getDocument', { depth: -1, pierce: true })
          const host = find(root, (node) => node.shadowRoots?.length)
          const box = host && find(host.shadowRoots[0], (node) => node.attributes?.includes('box'))
          const text = box && find(box, (node) => node.nodeValue === translation)
          if (text) {
            const { computedStyle } = await wc.debugger.sendCommand('CSS.getComputedStyleForNode', { nodeId: box.nodeId })
            return {
              image: (await wc.capturePage()).toPNG().toString('base64'),
              color: computedStyle.find((property) => property.name === 'background-color').value
            }
          }
          await new Promise((done) => setTimeout(done, 50))
        }
        throw new Error('Selection translation did not finish')
      } finally {
        wc.debugger.detach()
      }

      function find(node, test) {
        if (test(node)) return node
        for (const child of node.children ?? []) {
          const result = find(child, test)
          if (result) return result
        }
      }
    }, { url, translation })
    assert.equal(translated.color, base === 'light' ? 'rgb(255, 255, 255)' : 'rgb(37, 40, 51)')
    await writeFile(join(output, `${base}-translation-popup.png`), Buffer.from(translated.image, 'base64'))
    for (const [label, name, file] of [
      ['전체 방문 기록 보기', '방문 기록', 'history'],
      ['다운로드 보기', '다운로드', 'downloads'],
      ['비밀번호 관리자...', '비밀번호 관리자', 'passwords']
    ]) {
      await menu(app, label)
      await ui.getByRole('dialog', { name }).waitFor()
      await shot(ui, `${base}-${file}.png`)
      await closeDialog(ui)
    }
    await app.evaluate(({ BrowserWindow, session }) => {
      BrowserWindow.getAllWindows().find((win) => win.webContents.session === session.defaultSession).webContents.send('ai:confirm', {
        id: 'theme-fixture',
        agent: 'claude',
        kind: 'payment',
        title: '구매 버튼 클릭',
        origin: 'https://example.test',
        reason: '결제 확인',
        details: ['테마 검증용 확인 카드']
      })
    })
    await ui.getByRole('alertdialog', { name: '에이전트 동작 확인' }).waitFor()
    await shot(ui, `${base}-confirm.png`)
    await app.evaluate(({ BrowserWindow, session }) => {
      BrowserWindow.getAllWindows().find((win) => win.webContents.session === session.defaultSession).webContents.send('ai:confirm-done', 'theme-fixture')
    })
    await ui.evaluate(async ({ id, url }) => {
      await window.browser.bookmarks.toggle(id)
      await window.browser.tabs.navigate(id, url)
    }, { id, url: 'http://127.0.0.1:1/' })
    await ui.locator('.load-error').waitFor()
    await shot(ui, `${base}-error.png`)
    await ui.evaluate((id) => window.browser.tabs.close(id), id)
  }

  await menu(app, '테마…')
  const accent = ui.getByLabel('강조색')
  const toolbar = ui.getByLabel('툴바 배경')
  const toolbarColor = () => ui.locator('.toolbar').evaluate((el) => getComputedStyle(el).backgroundColor)
  const initialToolbar = await toolbarColor()
  const initialPanel = await ui.locator('.sidebar').evaluate((el) => getComputedStyle(el).backgroundColor)
  await toolbar.fill('#302243')
  await ui.getByLabel('AI 패널 배경').fill('#263e59')
  await accent.fill('#6edbb4')
  await ui.waitForFunction(() => document.documentElement.style.getPropertyValue('--custom-accent') === '#6edbb4')
  assert.notEqual(await toolbarColor(), initialToolbar)
  await privateUi.waitForFunction(() => document.documentElement.style.getPropertyValue('--custom-accent') === '#6edbb4')
  assert.equal(await privateUi.locator('.toolbar').evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(59, 48, 82)')
  await shot(ui, 'dark-custom.png')
  await closeDialog(ui)
  await dockPanel(ui, 'top')
  const panelColor = await ui.locator('.sidebar').evaluate((el) => getComputedStyle(el).backgroundColor)
  assert.notEqual(panelColor, initialPanel)
  await ui.getByRole('button', { name: 'AI 패널 위치' }).click()
  assert.equal(await ui.locator('.panel-dock-menu').evaluate((el) => getComputedStyle(el).backgroundColor), panelColor)
  await shot(ui, 'dark-custom-panel-top-menu.png')
  await ui.keyboard.press('Escape')
  await dockDragShot(ui, 'top', 'dark-custom-panel-top-drag.png')
  await menu(app, '테마…')
  const basePicker = ui.getByLabel('기본 테마')
  await basePicker.selectOption('light')
  await themeIs(app, [ui, privateUi], 'light')
  await accent.fill('#623fc3')
  await ui.waitForFunction(() => document.documentElement.style.getPropertyValue('--custom-accent') === '#623fc3')
  await basePicker.selectOption('dark')
  await themeIs(app, [ui, privateUi], 'dark')
  assert.equal(await accent.inputValue(), '#6edbb4')
  await assert.rejects(ui.evaluate(() => window.browser.theme.setColor('dark', 'accent', '#fff; color:red')), /색상 값/)
  await assert.rejects(ui.evaluate(() => window.browser.theme.setColor('dark', '__proto__', '#ffffff')), /색상 값/)
  assert.deepEqual(JSON.parse(await readFile(settingsPath, 'utf8')), {
    ai: { claude: { model: 'saved-model' } },
    untouched: true,
    theme: { base: 'dark', colors: { light: { accent: '#623fc3' }, dark: { toolbar: '#302243', sidebar: '#263e59', accent: '#6edbb4' } } }
  })
  await app.close()
  ;({ app, ui } = await launch())
  const privateAfterRestart = app.waitForEvent('window', { predicate: (window) => window !== ui })
  await menu(app, '새 시크릿 창')
  await themeIs(app, [ui, await privateAfterRestart], 'dark')
  await ui.waitForFunction(() => document.documentElement.style.getPropertyValue('--custom-accent') === '#6edbb4')
  await menu(app, '테마…')
  assert.equal(await ui.getByLabel('툴바 배경').inputValue(), '#302243')
  await ui.getByRole('button', { name: '초기화' }).click()
  await ui.waitForFunction(() => !document.documentElement.style.getPropertyValue('--custom-accent'))
  assert.equal(await toolbarColor(), initialToolbar)
  await ui.getByLabel('기본 테마').selectOption('light')
  await themeIs(app, [ui], 'light')
  assert.equal(await ui.getByLabel('강조색').inputValue(), '#623fc3')
  await ui.getByRole('button', { name: '초기화' }).click()
  await ui.waitForFunction(() => !document.documentElement.style.getPropertyValue('--custom-accent'))
  console.log(`Theme checks passed. Screenshots: ${output}`)
} finally {
  await Promise.allSettled(apps.map((app) => app.close()))
  server.close()
}
