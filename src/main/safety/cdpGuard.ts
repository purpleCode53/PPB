import { basename } from 'node:path'
import type { WebContents } from 'electron'
import type { AiAgentId } from '@shared/types'
import type { SafetyGate } from './gate'
import { clickRisk, INSPECT_SOURCE, keyRisk, typeRisk, type Risk, type TargetInfo } from './inspect'

/** Name of the isolated world PPB reads pages in; its contexts are hidden from the CDP client. */
const WORLD = '__ppb_guard__'

export interface GuardTarget {
  agent: AiAgentId
  tabId: number
  wc: WebContents
  /** Set when the command goes to a child session (an out-of-process frame or a worker). */
  childSession?: string
}

/** Thrown to refuse a CDP command; the message reaches the agent's tool result. */
export class GuardRefusal extends Error {}

/**
 * Checks the page-level CDP commands an AI agent sends through the bridge, before they reach the
 * tab. Input that would commit something (see inspect.ts) needs the user's approval.
 */
export class CdpGuard {
  /** Our isolated world per tab webContents: frame and context ids. */
  private readonly worlds = new Map<number, { frameId: string; contextId: number }>()
  /** Execution contexts of our world, so their events aren't forwarded (`<wcId>:<contextId>`). */
  private readonly ownContexts = new Set<string>()
  /** The open JavaScript dialog per webContents (type and message). */
  private readonly dialogs = new Map<number, { type: string; message: string }>()

  constructor(private readonly gate: SafetyGate) {}

  /** Throws GuardRefusal if the command must wait for the user. Returns 'skip' to answer `{}` without forwarding. */
  async check(target: GuardTarget, method: string, params: any): Promise<'skip' | void> {
    const risk = await this.riskOf(target, method, params ?? {})
    if (risk === 'skip') return 'skip'
    if (!risk) return
    const refusal = this.gate.check(target.agent, target.tabId, risk)
    if (refusal) throw new GuardRefusal(refusal)
  }

  private async riskOf(target: GuardTarget, method: string, p: any): Promise<Risk | null | 'skip'> {
    const { wc } = target
    switch (method) {
      case 'Input.dispatchMouseEvent':
        if (p.type !== 'mousePressed') return null
        if (target.childSession) return this.unknownFrame(wc)
        {
          const t = await this.inspect(wc, 'point', p.x, p.y)
          return clickRisk(t) ?? this.leaving(target.agent, t)
        }
      case 'Input.dispatchTouchEvent':
        if (p.type !== 'touchStart' || !p.touchPoints?.length) return null
        {
          const t = await this.inspect(wc, 'point', p.touchPoints[0].x, p.touchPoints[0].y)
          return clickRisk(t) ?? this.leaving(target.agent, t)
        }
      case 'Input.dispatchKeyEvent': {
        if (p.type !== 'keyDown' && p.type !== 'rawKeyDown') return null
        if (target.childSession) return this.unknownFrame(wc)
        const enter = p.key === 'Enter' || p.code === 'Enter' || p.code === 'NumpadEnter' || p.text === '\r'
        if (enter) {
          const t = await this.inspect(wc, 'focus')
          return keyRisk(t, 'Enter') ?? this.leaving(target.agent, t)
        }
        if (p.key === ' ') return keyRisk(await this.inspect(wc, 'focus'), ' ')
        if (typeof p.text === 'string' && p.text) return typeRisk(await this.inspect(wc, 'focus'))
        return null
      }
      case 'Input.insertText':
      case 'Input.imeSetComposition':
        if (target.childSession) return this.unknownFrame(wc)
        return typeRisk(await this.inspect(wc, 'focus'))
      case 'Input.dispatchDragEvent': {
        const files: string[] = Array.isArray(p.data?.files) ? p.data.files : []
        if (p.type !== 'drop' || !files.length) return null
        return uploadRisk(pageOrigin(wc), files, 'drop')
      }
      case 'DOM.setFileInputFiles': {
        const files: string[] = Array.isArray(p.files) ? p.files : []
        if (!files.length) return null
        return uploadRisk(pageOrigin(wc), files, 'input')
      }
      case 'Page.handleJavaScriptDialog': {
        const dialog = this.dialogs.get(wc.id)
        if (!p.accept || !dialog || dialog.type === 'alert') return null
        return {
          kind: 'dialog',
          title: `페이지의 ${dialog.type === 'beforeunload' ? '나가기' : '확인'} 대화상자에서 '확인' 누르기`,
          reason: '확인 대화상자는 보통 삭제·전송 같은 동작을 마지막으로 확인함',
          origin: pageOrigin(wc),
          details: dialog.message ? [dialog.message.slice(0, 500)] : undefined,
          key: `dialog|${dialog.message}`
        }
      }
      case 'Page.navigate':
        if (target.childSession || typeof p.url !== 'string') return null
        return this.gate.navigation(target.agent, pageOrigin(wc), p.url, '주소로 이동')
      // Downloads stay with PPB's own handling (the save dialog), whatever the client asks for.
      case 'Page.setDownloadBehavior':
        return 'skip'
      default:
        return null
    }
  }

  /** A new tab opened by the agent at `url` (Target.createTarget). Throws if it must wait. */
  checkNewTab(agent: AiAgentId, url: string): void {
    const risk = this.gate.navigation(agent, '', url, '새 탭')
    if (!risk) return
    const refusal = this.gate.check(agent, -1, risk)
    if (refusal) throw new GuardRefusal(refusal)
  }

  /** A click or Enter that leaves for another site: a link, or a form whose action is elsewhere. */
  private leaving(agent: AiAgentId, t: TargetInfo): Risk | null {
    if (t.crossFrame) return null
    if (t.href && !t.submit && !t.download) return this.gate.navigation(agent, t.origin, t.href, '링크 클릭')
    if (t.formAction && (t.submit || (t.inForm && t.editable))) return this.gate.navigation(agent, t.origin, t.formAction, '폼 제출')
    return null
  }

  /** Input sent straight into an out-of-process frame: PPB can't look inside, so it asks. */
  private unknownFrame(wc: WebContents): Risk {
    return {
      kind: 'frame',
      title: '다른 사이트 프레임 안 조작',
      reason: 'PPB가 안을 볼 수 없는 다른 출처 프레임 (결제·로그인 위젯일 수 있음)',
      origin: pageOrigin(wc),
      key: 'frame|child-session'
    }
  }

  /**
   * Forwarded CDP events pass through here. Returns false for events of PPB's own world, which
   * the client must not see; remembers dialogs.
   */
  observeEvent(agent: AiAgentId, wc: WebContents, method: string, params: any): boolean {
    switch (method) {
      case 'Page.frameNavigated':
        if (!params?.frame?.parentId && typeof params?.frame?.url === 'string') this.gate.visited(agent, params.frame.url)
        return true
      case 'Runtime.executionContextCreated':
        if (params?.context?.name === WORLD) {
          this.ownContexts.add(`${wc.id}:${params.context.id}`)
          return false
        }
        return true
      case 'Runtime.executionContextDestroyed':
        return !this.ownContexts.delete(`${wc.id}:${params?.executionContextId}`)
      case 'Runtime.executionContextsCleared':
        this.worlds.delete(wc.id)
        return true
      case 'Page.javascriptDialogOpening':
        this.dialogs.set(wc.id, { type: String(params?.type ?? ''), message: String(params?.message ?? '') })
        return true
      case 'Page.javascriptDialogClosed':
        this.dialogs.delete(wc.id)
        return true
      default:
        return true
    }
  }

  /** Reads what is under a point / focused, in PPB's isolated world of the tab's main frame. */
  private async inspect(wc: WebContents, mode: 'point' | 'focus', x = 0, y = 0): Promise<TargetInfo> {
    const expression = `(${INSPECT_SOURCE})(${JSON.stringify(mode)}, ${Number(x) || 0}, ${Number(y) || 0})`
    for (let attempt = 0; attempt < 2; attempt++) {
      const contextId = await this.world(wc, attempt > 0)
      try {
        const res = await wc.debugger.sendCommand('Runtime.evaluate', { expression, contextId, returnByValue: true })
        if (res.exceptionDetails) throw new Error(res.exceptionDetails.text ?? 'inspect failed')
        return JSON.parse(String(res.result?.value)) as TargetInfo
      } catch (err) {
        if (attempt > 0) throw new GuardRefusal(`PPB could not check this action safely (${(err as Error).message}); it was not performed.`)
      }
    }
    throw new GuardRefusal('PPB could not check this action safely; it was not performed.')
  }

  private async world(wc: WebContents, fresh: boolean): Promise<number> {
    const known = this.worlds.get(wc.id)
    if (known && !fresh) return known.contextId
    const { frameTree } = await wc.debugger.sendCommand('Page.getFrameTree')
    const frameId: string = frameTree.frame.id
    const { executionContextId } = await wc.debugger.sendCommand('Page.createIsolatedWorld', {
      frameId,
      worldName: WORLD,
      grantUniveralAccess: false
    })
    this.ownContexts.add(`${wc.id}:${executionContextId}`)
    this.worlds.set(wc.id, { frameId, contextId: executionContextId })
    return executionContextId
  }
}

function pageOrigin(wc: WebContents): string {
  try {
    return new URL(wc.getURL()).origin
  } catch {
    return ''
  }
}

function uploadRisk(origin: string, files: string[], how: 'input' | 'drop'): Risk {
  return {
    kind: 'upload',
    title: `파일 ${files.length}개를 페이지에 ${how === 'drop' ? '끌어 놓기' : '올리기'}`,
    reason: '내 컴퓨터의 파일이 이 사이트로 전송될 수 있음',
    origin,
    details: files.map((f) => `${basename(f)}  (${f})`),
    key: `upload|${files.join('|')}`
  }
}
