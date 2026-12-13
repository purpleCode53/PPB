// npm run dist:dir
// node test/shutdown/packaged.mjs release/0.2.3/mac-arm64/PPB.app
import assert from 'node:assert/strict'
import { execFile as execFileCallback, spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { promisify } from 'node:util'
import WebSocket from 'ws'
import { fakeCliEnv } from '../fakeCli.mjs'

assert.equal(process.platform, 'darwin')
assert.ok(process.argv[2], 'Pass the path to a locally packaged PPB.app')
const bundle = resolve(process.argv[2])
const executable = join(bundle, 'Contents/MacOS/PPB')
assert.ok(existsSync(executable), executable)
const execFile = promisify(execFileCallback)
const work = mkdtempSync(join(tmpdir(), 'ppb-shutdown-'))
const cli = join(work, 'claude')
writeFileSync(cli, `#!${process.execPath}
const { spawn } = require('node:child_process')
const fs = require('node:fs')
process.on('SIGTERM', () => {})
const helper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
fs.writeFileSync(process.env.PPB_TEST_CLI_PIDS, JSON.stringify([process.pid, helper.pid]))
process.stdin.resume()
setInterval(() => {}, 1000)
`, { mode: 0o700 })

const server = createServer((req, res) => {
  if (req.url === '/download') {
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename=quit.bin',
      'Content-Length': 10 * 1024 * 1024
    })
    res.write(Buffer.alloc(128 * 1024))
    return
  }
  res.end('<title>Shutdown fixture</title>')
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const url = `http://127.0.0.1:${server.address().port}/`

async function until(read, message) {
  const end = Date.now() + 7000
  while (Date.now() < end) {
    const value = await read()
    if (value) return value
    await sleep(30)
  }
  assert.fail(message)
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'))

async function processTree(pid) {
  const { stdout } = await execFile('/bin/ps', ['-axo', 'pid=,ppid=,state='])
  const entries = stdout.trim().split('\n').map((line) => line.trim().split(/\s+/))
  const tree = new Set([pid])
  for (let size = 0; size !== tree.size;) {
    size = tree.size
    for (const [id, parent] of entries) if (tree.has(Number(parent))) tree.add(Number(id))
  }
  return {
    descendants: [...tree].filter((id) => id !== pid),
    live: new Set(entries.filter(([, , state]) => !state.startsWith('Z')).map(([id]) => Number(id)))
  }
}

async function setup(endpoint, options) {
  const ws = new WebSocket(endpoint, { handshakeTimeout: 3000 })
  await once(ws, 'open')
  const message = once(ws, 'message')
  const params = {
    expression: `(${initialize.toString()})(${JSON.stringify(options)})`,
    awaitPromise: true,
    returnByValue: true
  }
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params }))
  try {
    const [data] = await message
    const reply = JSON.parse(data)
    assert.ok(!reply.error && !reply.result?.exceptionDetails, JSON.stringify(reply))
    assert.equal(reply.result.result.value, true)
  } finally {
    const closed = once(ws, 'close')
    ws.close()
    await closed
  }
}

// Run before the AppleEvent, then disconnect the debugger so it cannot hold up exit.
async function initialize({ url, profile, stalledExit }) {
  async function waitFor(read) {
    for (let attempt = 0; attempt < 180; attempt++) {
      const value = await read()
      if (value) return value
      await new Promise((resolve) => setTimeout(resolve, 30))
    }
    throw new Error(`Fixture timed out: ${read}`)
  }

  const main = await waitFor(() => process.mainModule)
  const { app, BrowserWindow, Menu, session } = main.require('electron')
  const { join } = process.getBuiltinModule('path')
  await app.whenReady()
  const win = await waitFor(() => BrowserWindow.getAllWindows()[0])
  const ui = win.webContents
  await waitFor(() => ui.getURL().endsWith('/index.html') && !ui.isLoading())
  const evalUi = (fn) => ui.executeJavaScript(`(${fn})()`)
  const id = await waitFor(() => evalUi(async () => (await window.browser?.tabs.getState())?.activeId))
  await ui.executeJavaScript(`window.browser.tabs.navigate(${id}, ${JSON.stringify(url)})`)
  await waitFor(() => evalUi(async () => (await window.browser.tabs.getState()).tabs[0]?.title === 'Shutdown fixture'))
  await waitFor(() => evalUi(async () => (await window.browser.history.query({})).entries.some((entry) => entry.title === 'Shutdown fixture')))

  session.defaultSession.once('will-download', (_event, item) => item.setSavePath(join(profile, 'quit.bin')))
  const page = win.contentView.children.find((view) => view.webContents && view.webContents !== ui).webContents
  void page.executeJavaScript(`location.href = ${JSON.stringify(url + 'download')}`)
  await waitFor(() => evalUi(async () => (await window.browser.downloads.list()).some((item) =>
    item.state === 'progressing' && item.receivedBytes > 0)))
  void evalUi(() => window.browser.ai.ask('Local shutdown fixture')).catch(() => {})

  const incognito = Menu.getApplicationMenu().items.flatMap((item) => item.submenu?.items ?? [])
    .find((item) => item.label === '새 시크릿 창')
  incognito.click(incognito, win)
  const privateWindow = BrowserWindow.getAllWindows().find((window) => window !== win)
  await waitFor(() => privateWindow.contentView.children.some((view) => view.webContents?.getURL().endsWith('/incognito.html')))
  if (privateWindow.webContents.session.storagePath !== null) throw new Error('Private partition persisted to disk')
  if (stalledExit) {
    app.exit = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0)
  }
  return true
}

async function run(round, stalledExit = false) {
  const profile = join(work, String(round))
  mkdirSync(profile)
  const cliFile = join(profile, 'cli-pids.json')
  const child = spawn(executable, ['--inspect=0', `--user-data-dir=${profile}`], {
    env: {
      ...process.env,
      PPB_AUTOMATION_EXPOSE: '1',
      ...fakeCliEnv({ claude: cli }),
      PPB_TEST_CLI_PIDS: cliFile
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const exited = once(child, 'exit')
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (data) => { stdout += data })
  child.stderr.on('data', (data) => { stderr += data })
  let descendants = []
  try {
    const endpoint = await until(() => stderr.match(/Debugger listening on (ws:\/\/\S+)/)?.[1], 'Node inspector did not start')
    await setup(endpoint, { url, profile, stalledExit })
    const cliPids = await until(() => existsSync(cliFile) && readJson(cliFile), 'CLI did not spawn')
    const endpointFile = join(profile, 'automation', 'endpoint.json')
    assert.ok(existsSync(endpointFile), 'The automation endpoint was not published')
    descendants = (await processTree(child.pid)).descendants
    assert.ok(cliPids.every((pid) => descendants.includes(pid)), 'CLI subprocesses must be running at quit')
    const start = Date.now()
    const request = execFile('/usr/bin/osascript', [
      '-e', 'with timeout of 5 seconds',
      '-e', `tell application ${JSON.stringify(bundle)} to quit`,
      '-e', 'end timeout'
    ], { timeout: 5500 })
    const [status] = await Promise.all([Promise.race([exited, sleep(5000, null, { ref: false })]), request])
    assert.ok(status, 'PPB PID remained alive for more than five seconds')
    assert.match(stderr, /\[shutdown\] async cleanup timed out/)
    assert.match(stdout, /\[shutdown\] exiting macOS app \(watchdog armed\)/)
    if (stalledExit || status[1] === 'SIGKILL') {
      assert.deepEqual(status, [null, 'SIGKILL'])
      assert.match(stderr, /\[shutdown\] native exit timed out/)
    } else assert.deepEqual(status, [0, null])

    const elapsed = Date.now() - start
    assert.ok(readJson(join(profile, 'history.json')).some((entry) => entry.url === url))
    const download = readJson(join(profile, 'downloads.json')).entries.find((entry) => entry.url === url + 'download')
    assert.equal(download?.state, 'interrupted')
    assert.ok(download.receivedBytes > 0)
    assert.ok(!existsSync(endpointFile), 'Automation endpoint remains after quit')
    await until(async () => {
      const { live } = await processTree(child.pid)
      return descendants.every((pid) => !live.has(pid))
    }, `PPB still has live descendants: ${descendants.join(', ')}`)
    console.log(`PASS quit ${round} ${elapsed} ms (${status[1] ?? status[0]}), data saved and descendants exited`)
  } catch (error) {
    console.error(stdout, stderr)
    throw error
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      const { descendants: liveDescendants } = await processTree(child.pid)
      for (const pid of liveDescendants) {
        try { process.kill(pid, 'SIGKILL') } catch (error) { if (error.code !== 'ESRCH') throw error }
      }
      child.kill('SIGKILL')
      await exited
    }
    child.stdout.destroy()
    child.stderr.destroy()
  }
}

try {
  for (let round = 1; round <= 10; round++) await run(round)
  await run(11, true)
} finally {
  server.closeAllConnections()
  server.close()
  rmSync(work, { recursive: true, force: true })
}
