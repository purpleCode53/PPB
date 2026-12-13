// npm run build && node test/tab-overview/e2e.mjs
// The all-tabs overview shows live, usable pages: several tabs render and take input at the same time.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import electronPath from 'electron'
import { _electron as electron } from 'playwright'
import { fakeCliEnv } from '../fakeCli.mjs'

const root = fileURLToPath(new URL('../..', import.meta.url))
const work = mkdtempSync(join(tmpdir(), 'ppb-tab-overview-'))
const profile = join(work, 'profile')
mkdirSync(profile)

const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://x')
  const n = url.searchParams.get('n') ?? '0'
  response.setHeader('Content-Type', 'text/html; charset=utf-8')
  if (url.pathname === '/link') {
    return response.end(`<!doctype html><title>Link</title><body style="margin:0">
      <a id="go" href="${url.searchParams.get('to')}" style="position:absolute;left:40px;top:40px;width:300px;height:80px;display:block;background:#ddd">Go</a>`)
  }
  response.end(`<!doctype html><html><title>Tab ${n}</title>
    <body style="margin:0;height:5000px;font:16px sans-serif">
    <input id="box" style="position:absolute;left:40px;top:40px;width:300px;height:40px">
    <button id="btn" style="position:absolute;left:40px;top:120px;width:200px;height:60px" onclick="clicks++">Click ${n}</button>
    <script>let clicks = 0; let frames = 0; (function tick() { frames++; requestAnimationFrame(tick) })()</script>
    </body></html>`)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
/** The same pages on another port: Chromium keeps one zoom for both ports of a host. */
const server2 = createServer(server.listeners('request')[0])
await new Promise((resolve) => server2.listen(0, '127.0.0.1', resolve))
const port2 = server2.address().port
const port = server.address().port
const base = `http://127.0.0.1:${port}/page`
/** Two sites (Chromium keeps page zoom per host): 127.0.0.1 and localhost. */
const site = (host, path) => `http://${host}:${port}${path}`
let app
let ui
let windowId

async function until(check, label, timeout = 6000) {
  const deadline = Date.now() + timeout
  let last
  while (Date.now() < deadline) {
    last = await check()
    if (last) return last
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.fail(label)
}

/** Every tab page attached to the window: [{ url, bounds, zoom }]. */
const attached = () => app.evaluate(({ BrowserWindow }, id) => {
  const win = BrowserWindow.fromId(id)
  return win.contentView.children
    .filter((view) => view.webContents && view.webContents.id !== win.webContents.id)
    .map((view) => ({ url: view.webContents.getURL(), bounds: view.getBounds(), zoom: view.webContents.getZoomFactor() }))
}, windowId)

/** Runs `code` in the tab page showing `?n=<n>`, attached or not. */
const inTab = (n, code) => app.evaluate(({ webContents }, { url, code }) => {
  const wc = webContents.getAllWebContents().find((w) => w.getURL() === url)
  return wc.executeJavaScript(code, true)
}, { url: `${base}?n=${n}`, code })

/** Sends real input events to the tab page showing `?n=<n>`, at CSS point (x, y) of the page. */
const input = (n, events) => app.evaluate(({ webContents }, { url, events }) => {
  const wc = webContents.getAllWebContents().find((w) => w.getURL() === url)
  const zoom = wc.getZoomFactor()
  if (events.some((e) => e.focus)) wc.focus()
  for (const e of events) {
    if (e.focus) continue
    const event = { ...e }
    if ('x' in event) {
      event.x = Math.round(event.x * zoom)
      event.y = Math.round(event.y * zoom)
    }
    wc.sendInputEvent(event)
  }
}, { url: `${base}?n=${n}`, events })

/** Page zoom of the tab showing `url`. */
const zoomOf = (url) => app.evaluate(({ webContents }, url) =>
  webContents.getAllWebContents().find((w) => w.getURL() === url)?.getZoomFactor(), url)

const inUrl = (url, code) => app.evaluate(({ webContents }, { url, code }) =>
  webContents.getAllWebContents().find((w) => w.getURL() === url).executeJavaScript(code, true), { url, code })

/** Clicks CSS point (x, y) of the tab showing `url`, with real input events. */
const clickUrl = (url, x, y) => app.evaluate(({ webContents }, { url, x, y }) => {
  const wc = webContents.getAllWebContents().find((w) => w.getURL() === url)
  const z = wc.getZoomFactor()
  for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, x: Math.round(x * z), y: Math.round(y * z), button: 'left', clickCount: 1 })
}, { url, x, y })

const near = (a, b) => typeof a === 'number' && Math.abs(a - b) < 0.01

const loaded = (url, label) => until(async () =>
  (await zoomOf(url)) !== undefined && (await inUrl(url, 'document.readyState').catch(() => '')) === 'complete', label)

/**
 * From a card, follows a link from site `from` to site `to`, ends the overview, goes back, and
 * checks that both sites have their own zoom again (`fromZoom`, `toZoom`), also in a new tab.
 */
async function crossSiteRoundTrip(from, fromZoom, to, toZoom, n) {
  const target = site(to, `/page?n=${n}`)
  const link = site(from, `/link?to=${encodeURIComponent(target)}`)
  const id = await ui.evaluate((url) => window.browser.tabs.create(url), link)
  await loaded(link, `link page on ${from}`)
  assert.ok(near(await zoomOf(link), fromZoom), `${from} starts at ${fromZoom}`)
  await openOverview()
  await liveMatchesCards(`link card on ${from} is live`)
  await clickUrl(link, 190, 80)
  await loaded(target, `card followed the link to ${to}`)
  await liveMatchesCards(`card scaled on ${to} after the link`)
  await ui.getByRole('button', { name: '모든 탭 보기 닫기' }).click()
  await until(async () => (await attached()).length === 1, 'overview closed')
  await until(async () => near(await zoomOf(target), toZoom), `${to} back to ${toZoom} after the overview`)
  await ui.evaluate((id) => window.browser.tabs.back(id), id)
  await loaded(link, `back on ${from}`)
  await until(async () => near(await zoomOf(link), fromZoom), `${from} keeps ${fromZoom} after going back`)
  const fresh = site(from, `/page?n=${n + 1}`)
  await ui.evaluate((url) => window.browser.tabs.create(url), fresh)
  await loaded(fresh, `new tab on ${from}`)
  assert.ok(near(await zoomOf(fresh), fromZoom), `new tab on ${from} at ${fromZoom} (${await zoomOf(fresh)})`)
}

/**
 * Two tabs on one host, different ports (`first` decides which opens first), at the host's zoom
 * `zoom`: after the overview both are back at `zoom`.
 */
async function sameHostTwoPorts(host, zoom, first, n) {
  const ports = first === 1 ? [port, port2] : [port2, port]
  const urls = ports.map((p, i) => `http://${host}:${p}/page?n=${n + i}`)
  const ids = []
  for (const url of urls) {
    ids.push(await ui.evaluate((url) => window.browser.tabs.create(url), url))
    await loaded(url, `${url} loaded`)
  }
  for (const url of urls) assert.ok(near(await zoomOf(url), zoom), `${url} starts at ${zoom}`)
  await openOverview()
  await liveMatchesCards(`${host} two ports: live`)
  for (const url of urls) assert.ok((await zoomOf(url)) < 1, `${url} scaled in the overview`)
  await ui.getByRole('button', { name: '모든 탭 보기 닫기' }).click()
  await until(async () => (await attached()).length === 1, 'overview closed')
  for (const url of urls) {
    await until(async () => near(await zoomOf(url), zoom), `${url} back at ${zoom} (${await zoomOf(url)})`)
  }
  for (const id of ids) await ui.evaluate((id) => window.browser.tabs.close(id), id)
}

/** A page that can't load (connection refused) on 127.0.0.1: Chromium shows its error page. */
const refused = (n) => `http://127.0.0.1:1/refused?n=${n}`

const hasLoadError = async (url) =>
  (await ui.evaluate(() => window.browser.tabs.getState())).tabs.some((t) => t.loadError?.url === url)

async function openError(url) {
  const id = await ui.evaluate((url) => window.browser.tabs.create(url), url)
  await until(async () => (await hasLoadError(url)) && (await zoomOf(url)) !== undefined, `error page for ${url}`)
  return id
}

async function openPage(url) {
  const id = await ui.evaluate((url) => window.browser.tabs.create(url), url)
  await loaded(url, `${url} loaded`)
  return id
}

async function overviewOpenClose(label) {
  await openOverview()
  await liveMatchesCards(label)
  await ui.getByRole('button', { name: '모든 탭 보기 닫기' }).click()
  await until(async () => (await attached()).length === 1, `${label}: overview closed`)
}

/**
 * An error page next to a real page of the same host (127.0.0.1, the user's 125%), opened in
 * `order`: error pages have a zoom of their own (100%), and each keeps its own after the overview.
 */
async function errorPageAndSite(order, n) {
  const error = refused(n)
  const real = site('127.0.0.1', `/page?n=${n}`)
  const ids = []
  for (const kind of order) ids.push(kind === 'error' ? await openError(error) : await openPage(real))
  assert.ok(near(await zoomOf(error), 1), 'error page starts at 100%')
  assert.ok(near(await zoomOf(real), 1.25), 'site starts at 125%')
  await overviewOpenClose(`error page and site (${order.join(', ')})`)
  await until(async () => near(await zoomOf(real), 1.25), `site back at 125% (${await zoomOf(real)})`)
  await until(async () => near(await zoomOf(error), 1), `error page back at 100% (${await zoomOf(error)})`)
  // Reloading the error page, and a new tab on the site, keep their own zoom.
  await ui.evaluate((id) => window.browser.tabs.reload(id), ids[order.indexOf('error')])
  await new Promise((resolve) => setTimeout(resolve, 400))
  await until(async () => (await hasLoadError(error)) && near(await zoomOf(error), 1), 'reloaded error page at 100%')
  const fresh = site('127.0.0.1', `/page?n=${n + 1}`)
  ids.push(await openPage(fresh))
  assert.ok(near(await zoomOf(fresh), 1.25), `new tab on the site at 125% (${await zoomOf(fresh)})`)
  for (const id of ids) await ui.evaluate((id) => window.browser.tabs.close(id), id)
}

async function launch() {
  const env = { ...process.env, ...fakeCliEnv(), PPB_LANGUAGE: 'ko' }
  delete env.ELECTRON_RENDERER_URL
  app = await electron.launch({ executablePath: electronPath, args: [root, `--user-data-dir=${profile}`], cwd: root, env })
  ui = await app.firstWindow()
  ui.setDefaultTimeout(7000)
  windowId = await (await app.browserWindow(ui)).evaluate((win) => win.id)
  await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).setSize(1400, 900), windowId)
  await ui.getByRole('button', { name: '모든 탭 보기', exact: true }).waitFor()
  await until(async () => (await ui.evaluate(() => window.browser.tabs.getState())).tabs.length === 1, 'first tab')
}

const click = (n, x, y) => input(n, [
  { type: 'mouseDown', x, y, button: 'left', clickCount: 1 },
  { type: 'mouseUp', x, y, button: 'left', clickCount: 1 }
])

/** The UI's preview area of each card, in window coordinates. */
const slots = () => ui.evaluate(() =>
  [...document.querySelectorAll('.overview-thumb')].map((el) => {
    const r = el.getBoundingClientRect()
    const x = Math.round(r.left)
    const y = Math.round(r.top)
    return { id: Number(el.dataset.id), live: el.classList.contains('live'), bounds: { x, y, width: Math.round(r.right) - x, height: Math.round(r.bottom) - y } }
  }))

const tabIdOf = async (n) => (await ui.evaluate(() => window.browser.tabs.getState())).tabs.find((t) => t.url.endsWith(`?n=${n}`))?.id

async function openOverview() {
  await ui.getByRole('button', { name: '모든 탭 보기', exact: true }).click()
  await ui.getByRole('dialog', { name: '모든 탭' }).waitFor()
}

/** Every live card has its page on it, at its preview area, scaled down. */
async function liveMatchesCards(label) {
  await until(async () => {
    const cards = (await slots()).filter((s) => s.live)
    const pages = await attached()
    if (cards.length === 0 || pages.length !== cards.length) return false
    const state = await ui.evaluate(() => window.browser.tabs.getState())
    return cards.every((card) => {
      // A new-tab page has no URL in the tab state.
      const url = state.tabs.find((t) => t.id === card.id)?.url
      const page = pages.find((p) => (url ? p.url === url : /\/(newtab|incognito)\.html$/.test(p.url)))
      return page && JSON.stringify(page.bounds) === JSON.stringify(card.bounds) && page.zoom < 1
    })
  }, label).catch(async (err) => {
    console.log(JSON.stringify(await slots()), JSON.stringify(await attached()))
    throw err
  })
}

const sendCommand = (command) => app.evaluate(({ BrowserWindow }, { id, command }) => {
  BrowserWindow.fromId(id).webContents.send('ui:command', command)
}, { id: windowId, command })

try {
  await launch()

  // Three pages; the first one gets a zoom of its own, which the overview must give back.
  const { activeId: firstId } = await ui.evaluate(() => window.browser.tabs.getState())
  await ui.evaluate(({ id, url }) => window.browser.tabs.navigate(id, url), { id: firstId, url: `${base}?n=1` })
  for (const n of [2, 3]) await ui.evaluate((url) => window.browser.tabs.create(url), `${base}?n=${n}`)
  for (const n of [1, 2, 3]) await until(() => tabIdOf(n), `tab ${n} loaded`)
  await until(async () => (await inTab(3, 'document.readyState')) === 'complete', 'page 3 loaded')
  await app.evaluate(({ webContents }, url) => {
    webContents.getAllWebContents().find((w) => w.getURL() === url).setZoomFactor(1.25)
  }, `${base}?n=1`)
  // Same site: Chromium shares the zoom.
  assert.equal((await attached()).length, 1, 'only the active tab is on the window')

  await openOverview()
  await liveMatchesCards('every card shows its live page in place')
  assert.equal((await attached()).length, 3)
  console.log('PASS overview attaches each tab page over its card, scaled down')

  // All three pages render at once: visible and their animation frames keep running.
  for (const n of [1, 2, 3]) assert.equal(await inTab(n, 'document.visibilityState'), 'visible', `page ${n} visible`)
  const before = await Promise.all([1, 2, 3].map((n) => inTab(n, 'frames')))
  await new Promise((resolve) => setTimeout(resolve, 600))
  const after = await Promise.all([1, 2, 3].map((n) => inTab(n, 'frames')))
  after.forEach((count, i) => assert.ok(count - before[i] > 5, `page ${i + 1} keeps rendering (${before[i]} -> ${count})`))
  console.log('PASS three pages render at the same time')

  // Input in two cards, interleaved: clicks, typing and scrolling each reach their own page.
  await click(1, 140, 150)
  await click(2, 140, 150)
  await click(2, 140, 150)
  await until(async () => (await inTab(1, 'clicks')) === 1 && (await inTab(2, 'clicks')) === 2, 'clicks reach each page')
  await click(1, 190, 60)
  await input(1, [{ focus: true }, ...[...'one'].map((c) => ({ type: 'char', keyCode: c }))])
  await until(async () => (await inTab(1, 'document.getElementById("box").value')) === 'one', 'typing in page 1')
  // Focusing a card's page selects that card.
  const id1 = await tabIdOf(1)
  await ui.locator(`.overview-card.selected[data-id="${id1}"]`).waitFor()
  await click(3, 190, 60)
  await input(3, [{ focus: true }, ...[...'three'].map((c) => ({ type: 'char', keyCode: c }))])
  await until(async () => (await inTab(3, 'document.getElementById("box").value')) === 'three', 'typing in page 3')
  assert.equal(await inTab(1, 'document.getElementById("box").value'), 'one')
  await ui.locator(`.overview-card.selected[data-id="${await tabIdOf(3)}"]`).waitFor()
  await input(2, [{ type: 'mouseWheel', x: 400, y: 400, deltaX: 0, deltaY: -600 }])
  await until(async () => (await inTab(2, 'scrollY')) > 0, 'wheel scrolls page 2')
  assert.equal(await inTab(1, 'scrollY'), 0)
  console.log('PASS clicks, typing and wheel scrolling work in several cards at once, focus selects the card')

  // A page in a card may not take over the window.
  await inTab(2, 'document.body.requestFullscreen().catch(() => {})')
  await new Promise((resolve) => setTimeout(resolve, 600))
  assert.equal(await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).isFullScreen(), windowId), false)
  await liveMatchesCards('fullscreen from a card leaves the overview in place')

  // A dialog over the overview: the live pages step aside, then come back.
  await sendCommand('history')
  await until(async () => (await attached()).length === 0, 'pages leave for the history dialog')
  await ui.keyboard.press('Escape')
  await liveMatchesCards('pages come back after the dialog')
  console.log('PASS fullscreen refused in a card; dialogs hide and restore the live pages')

  // Closing a card closes its tab; the other pages stay live.
  const id3 = await tabIdOf(3)
  await ui.locator(`.overview-card[data-id="${id3}"] .overview-close`).click()
  await until(async () => !(await tabIdOf(3)), 'tab 3 closed')
  await liveMatchesCards('remaining cards stay live')
  assert.equal((await attached()).length, 2)

  // The title row switches tabs and ends the overview; the page is back at full size and zoom.
  const id2 = await tabIdOf(2)
  await ui.locator(`.overview-card[data-id="${id2}"] .overview-label`).click()
  await ui.getByRole('dialog', { name: '모든 탭' }).waitFor({ state: 'detached' })
  const content = await ui.locator('.content').evaluate((el) => {
    const r = el.getBoundingClientRect()
    const x = Math.round(r.left)
    const y = Math.round(r.top)
    return { x, y, width: Math.round(r.right) - x, height: Math.round(r.bottom) - y }
  })
  await until(async () => {
    const pages = await attached()
    return pages.length === 1 && pages[0].url === `${base}?n=2` && JSON.stringify(pages[0].bounds) === JSON.stringify(content)
  }, 'only tab 2 is shown, in the page area')
  assert.equal((await ui.evaluate(() => window.browser.tabs.getState())).activeId, id2)
  for (const n of [1, 2]) {
    const zoom = await app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((w) => w.getURL() === url).getZoomFactor(), `${base}?n=${n}`)
    assert.ok(Math.abs(zoom - 1.25) < 0.01, `page ${n} zoom restored (${zoom})`)
  }
  // Pages kept what was done in the overview.
  assert.equal(await inTab(1, 'document.getElementById("box").value'), 'one')
  console.log('PASS × closes a tab, the title row switches to it and the page returns to the page area with its zoom')

  // Following a link to another site from a card: the site left behind gets its own zoom back
  // (the user's 125% on 127.0.0.1, 100% on localhost), for going back and for new tabs.
  await crossSiteRoundTrip('127.0.0.1', 1.25, 'localhost', 1, 40)
  await crossSiteRoundTrip('localhost', 1, '127.0.0.1', 1.25, 50)
  console.log('PASS a card that leaves for another site gives both sites their zoom back (125% and 100%)')

  // One host on two ports shares its zoom: neither card may take the other's scaled zoom for the user's.
  await sameHostTwoPorts('localhost', 1, 1, 70)
  await sameHostTwoPorts('localhost', 1, 2, 72)
  await sameHostTwoPorts('127.0.0.1', 1.25, 1, 74)
  await sameHostTwoPorts('127.0.0.1', 1.25, 2, 76)
  console.log('PASS same host on two ports, either order, 100% and 125%')

  // Error pages share one zoom of their own, not their host's.
  await errorPageAndSite(['error', 'page'], 80)
  await errorPageAndSite(['page', 'error'], 82)
  // A card follows a link that fails: the error page and the site it left keep their own zoom.
  {
    const error = refused(84)
    const link = site('127.0.0.1', `/link?to=${encodeURIComponent(error)}`)
    const id = await openPage(link)
    await openOverview()
    await liveMatchesCards('link card before the failing link')
    await clickUrl(link, 190, 80)
    await until(() => hasLoadError(error), 'card shows the error page')
    await liveMatchesCards('error page scaled in its card')
    await ui.getByRole('button', { name: '모든 탭 보기 닫기' }).click()
    await until(async () => (await attached()).length === 1, 'overview closed')
    await until(async () => near(await zoomOf(error), 1), `failed card's error page at 100% (${await zoomOf(error)})`)
    await ui.evaluate((id) => window.browser.tabs.back(id), id)
    await loaded(link, 'back on the site')
    await until(async () => near(await zoomOf(link), 1.25), `site at 125% after going back (${await zoomOf(link)})`)
    await ui.evaluate((id) => window.browser.tabs.close(id), id)
  }
  console.log('PASS error pages keep their own zoom apart from their host, both orders and after a failing link')

  // Esc and the toolbar button end the overview too.
  await openOverview()
  await liveMatchesCards('reopened')
  await ui.locator('.overview-grid').focus()
  await ui.keyboard.press('Escape')
  await ui.getByRole('dialog', { name: '모든 탭' }).waitFor({ state: 'detached' })
  await until(async () => (await attached()).length === 1, 'Esc leaves one page on the window')

  // Many tabs: only cards fully in view (and at most 12) are live; scrolling moves the live set.
  const tabCount = async () => (await ui.evaluate(() => window.browser.tabs.getState())).tabs.length
  const extra = 20 - (await tabCount())
  for (let n = 10; n < 10 + extra; n++) await ui.evaluate((url) => window.browser.tabs.create(url), `${base}?n=${n}`)
  await until(async () => (await tabCount()) === 20, '20 tabs')
  await openOverview()
  await liveMatchesCards('many tabs: live cards match pages')
  const first = await slots()
  const liveFirst = first.filter((s) => s.live)
  assert.ok(liveFirst.length <= 12, `at most 12 live (${liveFirst.length})`)
  assert.ok(liveFirst.length < first.length, 'cards out of view are not live')
  const grid = await ui.locator('.overview-grid').boundingBox()
  for (const s of liveFirst) assert.ok(s.bounds.y >= grid.y - 1 && s.bounds.y + s.bounds.height <= grid.y + grid.height + 1, 'live cards are fully in view')
  // Opening scrolls to the active (last) card: go to the top.
  await ui.locator('.overview-grid').evaluate((el) => el.scrollTo(0, 0))
  await until(async () => {
    const live = (await slots()).filter((s) => s.live).map((s) => s.id)
    return live.length > 0 && JSON.stringify(live) !== JSON.stringify(liveFirst.map((s) => s.id))
  }, 'scrolling changes which cards are live')
  await liveMatchesCards('after scrolling, live cards match pages')
  console.log(`PASS 20 tabs: ${liveFirst.length} live cards in view, the rest snapshots; scrolling moves the live set`)

  // The window changes size under the overview: cards and pages move together.
  await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id).setSize(1000, 760), windowId)
  await liveMatchesCards('after a resize, live cards match pages')
  console.log('PASS window resize keeps pages on their cards')

  // The toolbar button closes it as well.
  await ui.getByRole('button', { name: '모든 탭 보기', exact: true }).click()
  await ui.getByRole('dialog', { name: '모든 탭' }).waitFor({ state: 'detached' })
  await until(async () => (await attached()).length === 1, 'toolbar button leaves one page on the window')

  // The AI panel closed, or docked on another side: the overview still lines pages up with cards.
  for (const side of ['left', 'top', 'bottom', 'right']) {
    await ui.getByRole('button', { name: 'AI 패널 위치' }).click()
    await ui.getByRole('button', { name: { left: '왼쪽에 두기', right: '오른쪽에 두기', top: '위에 두기', bottom: '아래에 두기' }[side] }).click()
    await ui.locator(`.main[data-dock="${side}"]`).waitFor()
    await openOverview()
    await liveMatchesCards(`AI panel on the ${side}: live cards match pages`)
    await ui.getByRole('button', { name: '모든 탭 보기 닫기' }).click()
    await until(async () => (await attached()).length === 1, `closed with the panel on the ${side}`)
  }
  await ui.getByRole('button', { name: 'AI 패널', exact: true }).click()
  await openOverview()
  await liveMatchesCards('AI panel closed: live cards match pages')
  await ui.getByRole('button', { name: '모든 탭 보기 닫기' }).click()
  console.log('PASS AI panel docked on four sides and closed')

  // A private window has its own overview with live pages.
  const opened = app.waitForEvent('window')
  await app.evaluate(({ BrowserWindow, Menu }, id) => {
    const find = (items) => {
      for (const item of items) {
        if (item.label === '새 시크릿 창') return item
        const nested = item.submenu && find(item.submenu.items)
        if (nested) return nested
      }
    }
    const item = find(Menu.getApplicationMenu().items)
    item.click(item, BrowserWindow.fromId(id), {})
  }, windowId)
  ui = await opened
  ui.setDefaultTimeout(7000)
  windowId = await (await app.browserWindow(ui)).evaluate((win) => win.id)
  await until(async () => (await ui.evaluate(() => window.browser.tabs.getState())).incognito === true, 'private window')
  await until(async () => (await ui.evaluate(() => window.browser.tabs.getState())).tabs.length === 1, 'private start tab')
  await ui.evaluate((url) => window.browser.tabs.create(url), `${base}?n=90`)
  await until(() => tabIdOf(90), 'private tab loaded')
  await openOverview()
  await liveMatchesCards('private window: live cards match pages')
  assert.equal((await attached()).length, 2)
  await click(90, 140, 150)
  await until(async () => (await inTab(90, 'clicks')) === 1, 'click in a private card')
  await ui.getByRole('button', { name: '모든 탭 보기 닫기' }).click()
  await until(async () => (await attached()).length === 1, 'private overview closed')
  console.log('PASS private window overview')

  // Chromium keeps zoom per site across restarts: nothing of the overview's scaling may remain.
  await app.close()
  await launch()
  for (const [host, zoom] of [['127.0.0.1', 1.25], ['localhost', 1]]) {
    const url = site(host, '/page?n=60')
    await ui.evaluate((url) => window.browser.tabs.create(url), url)
    await loaded(url, `${host} after restart`)
    assert.ok(near(await zoomOf(url), zoom), `${host} at ${zoom} after restart (${await zoomOf(url)})`)
  }
  await openError(refused(99))
  assert.ok(near(await zoomOf(refused(99)), 1), `error page at 100% after restart (${await zoomOf(refused(99))})`)
  console.log('PASS site zoom after restart')
  console.log('PASS tab overview e2e')
} finally {
  await app?.close().catch(() => {})
  server.close()
  server2.close()
  rmSync(work, { recursive: true, force: true })
}
