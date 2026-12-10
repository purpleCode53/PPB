import { randomBytes, randomUUID } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { AddressInfo } from 'node:net'
import { app, type WebContents } from 'electron'
import { WebSocketServer, type WebSocket } from 'ws'
import type { TabManager } from '../tabs'

/**
 * A Chrome DevTools Protocol endpoint that exposes PPB's tabs — and only its tabs — to automation
 * clients such as Playwright MCP (`--cdp-endpoint`) or Playwright's `chromium.connectOverCDP()`.
 *
 * Why not Electron's `--remote-debugging-port`? That port is unauthenticated, is open to every
 * local process for the whole session, exposes the browser UI renderer as a page, and can't open
 * tabs (`Target.createTarget` is unsupported). Instead, this bridge:
 *  - listens on 127.0.0.1 behind an unguessable URL path, only while automation is in use;
 *  - serves one client at a time (see `accept`), each at its own path so it is known who drives;
 *  - emulates the browser-level `Target` domain on top of the tab list kept by TabManager;
 *  - forwards page-level traffic to each tab through `webContents.debugger`.
 */
/** Who drives the bridge: an AI agent by id, or `external` for a tool given the published endpoint. */
export type BridgeClient = string

export const EXTERNAL_CLIENT: BridgeClient = 'external'

const CLIENT_NAME = /^[a-z][a-z0-9-]{0,31}$/

export class CdpBridge {
  private server: WebSocketServer | null = null
  /** `ws://127.0.0.1:<port>/devtools/browser/<secret>`; each client connects at `<base>/<client>`. */
  private base: Promise<string> | null = null
  private client: { name: BridgeClient; conn: BridgeConnection } | null = null
  /** Clients in the middle of a task; their connection is never taken over. */
  private readonly busy = new Set<BridgeClient>()

  constructor(private readonly tabs: TabManager) {}

  /** Starts listening (once) and returns the ws:// endpoint `client` should hand to its CDP library. */
  async start(client: BridgeClient): Promise<string> {
    if (!CLIENT_NAME.test(client)) throw new Error(`Invalid automation client name: ${client}`)
    this.base ??= this.listen().catch((err: Error) => {
      this.base = null
      throw err
    })
    return `${await this.base}/${client}`
  }

  /**
   * Marks a client as working (an agent answering) or idle. A working client keeps the bridge;
   * an idle one is disconnected when another client connects, and its CDP library reconnects
   * on its next command.
   */
  setBusy(client: BridgeClient, busy: boolean): void {
    if (busy) this.busy.add(client)
    else this.busy.delete(client)
  }

  private async listen(): Promise<string> {
    const basePath = `/devtools/browser/${randomBytes(24).toString('hex')}`
    const server = new WebSocketServer({
      host: '127.0.0.1',
      port: 0,
      maxPayload: 256 * 1024 * 1024,
      // Only `<basePath>/<client>`; anything else is refused before the upgrade.
      verifyClient: (info: { req: IncomingMessage }) => this.clientOf(info.req.url, basePath) !== null
    })
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve)
      server.once('error', reject)
    })
    server.on('connection', (ws, req) => {
      const name = this.clientOf(req.url, basePath)
      if (name === null) {
        ws.close(1008, 'Unknown endpoint')
        return
      }
      this.accept(ws, name)
    })
    this.server = server
    const { port } = server.address() as AddressInfo
    return `ws://127.0.0.1:${port}${basePath}`
  }

  private clientOf(url: string | undefined, basePath: string): BridgeClient | null {
    const path = (url ?? '').split('?')[0]
    if (!path.startsWith(basePath + '/')) return null
    const name = path.slice(basePath.length + 1)
    return CLIENT_NAME.test(name) ? name : null
  }

  /**
   * One driver at a time: two clients fighting over the same tabs is never useful. A newcomer takes
   * over from an idle client (e.g. Codex after Claude finished its answer), but never from one
   * that is working or from an external tool, whose activity PPB can't see.
   */
  private accept(ws: WebSocket, name: BridgeClient): void {
    const current = this.client
    if (current && current.name !== name && (this.busy.has(current.name) || current.name === EXTERNAL_CLIENT)) {
      // Close reasons are capped at 123 bytes; keep it short (and ASCII).
      ws.close(1013, `PPB tabs are being automated by ${current.name}; try again when it is done`)
      return
    }
    if (current) {
      this.client = null
      current.conn.close()
    }
    const conn = new BridgeConnection(ws, this.tabs)
    const entry = { name, conn }
    this.client = entry
    ws.on('close', () => {
      conn.dispose()
      if (this.client === entry) this.client = null
    })
  }

  stop(): void {
    this.client?.conn.close()
    this.client = null
    this.busy.clear()
    this.server?.close()
    this.server = null
    this.base = null
  }
}

interface CdpMessage {
  id?: number
  method?: string
  params?: any
  sessionId?: string
}

/** Thrown to answer a command with a CDP error instead of a result. */
class CdpError extends Error {}

interface Attachment {
  tabId: number
  wc: WebContents
  /** Session id we hand to the client for the tab's top-level page session. */
  sessionId: string
  targetId: string
  /** Child sessions (OOPIFs, workers) that the page session auto-attached to. */
  childSessions: Set<string>
  detach(): void
}

const BROWSER_TARGET_ID = 'ppb-browser'
/** All tabs share Electron's default session, reported to clients as one browser context. */
const BROWSER_CONTEXT_ID = 'PPB0DEFAULT0CONTEXT'

class BridgeConnection {
  private autoAttach = false
  private discoverTargets = false
  private readonly attachments = new Map<number, Attachment>()
  private readonly sessions = new Map<string, Attachment>()
  private readonly targetIds = new Map<number, string>()
  /** In-flight announcements of new tabs; Target.createTarget must not answer before its tab is attached. */
  private readonly announcing = new Map<number, Promise<void>>()
  private disposed = false

  private readonly onTabAdded = (id: number): void => {
    const done = this.announce(id).finally(() => this.announcing.delete(id))
    this.announcing.set(id, done)
  }

  private readonly onTabRemoved = (id: number): void => {
    this.forget(id)
  }

  constructor(
    private readonly ws: WebSocket,
    private readonly tabs: TabManager
  ) {
    tabs.on('added', this.onTabAdded)
    tabs.on('removed', this.onTabRemoved)
    ws.on('message', (data) => {
      let msg: CdpMessage
      try {
        msg = JSON.parse(String(data))
      } catch {
        return
      }
      void this.handle(msg)
    })
  }

  close(): void {
    this.ws.close()
    this.dispose()
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.tabs.off('added', this.onTabAdded)
    this.tabs.off('removed', this.onTabRemoved)
    for (const att of this.attachments.values()) att.detach()
    this.attachments.clear()
    this.sessions.clear()
  }

  private send(msg: object): void {
    if (!this.disposed && this.ws.readyState === this.ws.OPEN) this.ws.send(JSON.stringify(msg))
  }

  private async handle(msg: CdpMessage): Promise<void> {
    const { id, method = '', params = {}, sessionId } = msg
    try {
      const result = sessionId ? await this.pageCommand(sessionId, method, params) : await this.browserCommand(method, params)
      this.send({ id, sessionId, result: result ?? {} })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      this.send({ id, sessionId, error: { code: -32000, message } })
    }
  }

  // ---- browser-level commands (emulated) ----

  private async browserCommand(method: string, params: any): Promise<unknown> {
    switch (method) {
      case 'Browser.getVersion':
        return {
          protocolVersion: '1.3',
          product: `Chrome/${process.versions.chrome}`,
          revision: '',
          userAgent: app.userAgentFallback,
          jsVersion: process.versions.v8
        }
      case 'Target.setAutoAttach':
        this.autoAttach = !!params.autoAttach
        if (this.autoAttach) for (const id of this.orderedTabIds()) await this.announce(id)
        return {}
      case 'Target.setDiscoverTargets':
        this.discoverTargets = !!params.discover
        if (this.discoverTargets) {
          for (const id of this.orderedTabIds()) {
            const info = await this.targetInfo(id)
            if (info) this.send({ method: 'Target.targetCreated', params: { targetInfo: info } })
          }
        }
        return {}
      case 'Target.getTargets': {
        const infos = await Promise.all(this.orderedTabIds().map((id) => this.targetInfo(id)))
        return { targetInfos: infos.filter(Boolean) }
      }
      case 'Target.getTargetInfo':
        if (!params.targetId || params.targetId === BROWSER_TARGET_ID) {
          return { targetInfo: { targetId: BROWSER_TARGET_ID, type: 'browser', title: '', url: '', attached: true, canAccessOpener: false } }
        }
        return { targetInfo: await this.targetInfo(this.tabIdForTarget(params.targetId)) }
      case 'Target.getBrowserContexts':
        return { browserContextIds: [] }
      // Cookies live in the shared session; any tab's Network domain can read and write them.
      case 'Storage.getCookies':
        return this.anyTabCommand('Network.getAllCookies')
      case 'Storage.setCookies':
        return this.anyTabCommand('Network.setCookies', { cookies: params.cookies })
      case 'Storage.clearCookies':
        return this.anyTabCommand('Network.clearBrowserCookies')
      case 'Target.createTarget': {
        const url = typeof params.url === 'string' && params.url ? params.url : 'about:blank'
        const tabId = this.tabs.create(url)
        await this.announcing.get(tabId)
        const targetId = await this.resolveTargetId(tabId)
        if (!targetId) throw new CdpError('Failed to create target')
        return { targetId }
      }
      case 'Target.closeTarget':
        this.tabs.close(this.tabIdForTarget(params.targetId))
        return { success: true }
      case 'Target.activateTarget':
        this.tabs.activate(this.tabIdForTarget(params.targetId))
        return {}
      case 'Target.attachToTarget': {
        const att = await this.attach(this.tabIdForTarget(params.targetId), false)
        return { sessionId: att.sessionId }
      }
      case 'Target.detachFromTarget': {
        const att = params.sessionId ? this.sessions.get(params.sessionId) : undefined
        if (!att) return {}
        // A child session (OOPIF / worker) is owned by the page's own Target domain.
        if (params.sessionId !== att.sessionId) return att.wc.debugger.sendCommand('Target.detachFromTarget', params)
        this.forget(att.tabId)
        return {}
      }
      // Context-wide settings Playwright applies on connect; PPB keeps its own defaults.
      case 'Browser.setDownloadBehavior':
      case 'Browser.grantPermissions':
      case 'Browser.resetPermissions':
        return {}
      case 'Browser.close':
        throw new CdpError('Closing PPB from automation is not allowed')
      default:
        throw new CdpError(`'${method}' wasn't found`)
    }
  }

  // ---- page-level commands (forwarded to the tab's webContents.debugger) ----

  private async pageCommand(sessionId: string, method: string, params: any): Promise<unknown> {
    const att = this.sessions.get(sessionId)
    if (!att) throw new CdpError(`No session with given id: ${sessionId}`)
    const childSession = sessionId === att.sessionId ? undefined : sessionId
    if (!childSession && method === 'Page.bringToFront') this.tabs.activate(att.tabId)
    return att.wc.debugger.sendCommand(method, params, childSession)
  }

  private async anyTabCommand(method: string, params?: object): Promise<unknown> {
    const id = this.orderedTabIds()[0]
    if (id === undefined) throw new CdpError('No open tabs')
    const att = await this.attach(id, false)
    return att.wc.debugger.sendCommand(method, params)
  }

  // ---- tab ↔ target bookkeeping ----

  /** Active tab first, so clients that pick the first page start on what the user is looking at. */
  private orderedTabIds(): number[] {
    const ids = this.tabs.ids()
    const active = this.tabs.activeTabId
    return active === null ? ids : [active, ...ids.filter((id) => id !== active)]
  }

  private tabIdForTarget(targetId: unknown): number {
    for (const [tabId, id] of this.targetIds) if (id === targetId) return tabId
    throw new CdpError(`No target with given id found`)
  }

  /** The real CDP targetId of a tab, so frame ids reported by the page line up with it. */
  private async resolveTargetId(tabId: number): Promise<string | null> {
    const known = this.targetIds.get(tabId)
    if (known) return known
    const wc = this.tabs.webContentsOf(tabId)
    if (!wc || wc.isDestroyed()) return null
    const dbg = wc.debugger
    const wasAttached = dbg.isAttached()
    try {
      if (!wasAttached) dbg.attach('1.3')
      const { targetInfo } = await dbg.sendCommand('Target.getTargetInfo')
      this.targetIds.set(tabId, targetInfo.targetId)
      return targetInfo.targetId
    } catch {
      return null
    } finally {
      if (!wasAttached && !this.attachments.has(tabId) && dbg.isAttached()) dbg.detach()
    }
  }

  private async targetInfo(tabId: number): Promise<object | null> {
    const wc = this.tabs.webContentsOf(tabId)
    const targetId = await this.resolveTargetId(tabId)
    if (!wc || wc.isDestroyed() || !targetId) return null
    return {
      targetId,
      type: 'page',
      title: wc.getTitle(),
      url: wc.getURL() || 'about:blank',
      browserContextId: BROWSER_CONTEXT_ID,
      attached: this.attachments.has(tabId),
      canAccessOpener: false
    }
  }

  /** Reports a tab to the client per its setAutoAttach / setDiscoverTargets subscriptions. */
  private async announce(tabId: number): Promise<void> {
    if (this.discoverTargets) {
      const info = await this.targetInfo(tabId)
      if (info) this.send({ method: 'Target.targetCreated', params: { targetInfo: info } })
    }
    if (this.autoAttach && !this.attachments.has(tabId)) await this.attach(tabId, true).catch(() => {})
  }

  private async attach(tabId: number, notify: boolean): Promise<Attachment> {
    const existing = this.attachments.get(tabId)
    if (existing) return existing
    const wc = this.tabs.webContentsOf(tabId)
    const targetId = await this.resolveTargetId(tabId)
    if (!wc || wc.isDestroyed() || !targetId) throw new CdpError('No target with given id found')
    if (this.disposed) throw new CdpError('Connection closed')

    const dbg = wc.debugger
    if (!dbg.isAttached()) dbg.attach('1.3')
    const sessionId = randomUUID().replace(/-/g, '').toUpperCase()

    const onMessage = (_e: Electron.Event, method: string, params: any, childSession?: string): void => {
      // Child sessions are flattened onto this connection; remember which tab routes them.
      if (method === 'Target.attachedToTarget') {
        att.childSessions.add(params.sessionId)
        this.sessions.set(params.sessionId, att)
      } else if (method === 'Target.detachedFromTarget') {
        att.childSessions.delete(params.sessionId)
        this.sessions.delete(params.sessionId)
      }
      this.send({ method, params, sessionId: childSession || sessionId })
    }
    const onDetach = (): void => this.forget(tabId)
    dbg.on('message', onMessage)
    dbg.on('detach', onDetach)

    const att: Attachment = {
      tabId,
      wc,
      sessionId,
      targetId,
      childSessions: new Set(),
      detach: () => {
        dbg.off('message', onMessage)
        dbg.off('detach', onDetach)
        if (!wc.isDestroyed() && dbg.isAttached()) {
          try {
            dbg.detach()
          } catch {
            // already gone
          }
        }
      }
    }
    this.attachments.set(tabId, att)
    this.sessions.set(sessionId, att)

    if (notify) {
      const targetInfo = await this.targetInfo(tabId)
      this.send({ method: 'Target.attachedToTarget', params: { sessionId, targetInfo, waitingForDebugger: false } })
    }
    return att
  }

  /** Drops a tab that closed or was detached, telling the client its session and target are gone. */
  private forget(tabId: number): void {
    const att = this.attachments.get(tabId)
    const targetId = this.targetIds.get(tabId)
    this.targetIds.delete(tabId)
    if (att) {
      this.attachments.delete(tabId)
      this.sessions.delete(att.sessionId)
      for (const child of att.childSessions) this.sessions.delete(child)
      att.detach()
      this.send({ method: 'Target.detachedFromTarget', params: { sessionId: att.sessionId, targetId: att.targetId } })
    }
    if (targetId && this.discoverTargets) this.send({ method: 'Target.targetDestroyed', params: { targetId } })
  }
}
