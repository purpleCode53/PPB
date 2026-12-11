import { join } from 'node:path'
import { app, BrowserWindow, dialog, Menu, type MenuItemConstructorOptions, type WebContents } from 'electron'
import type { AiAgentId } from '@shared/types'
import {
  defaultTranslateTarget,
  isTranslateLanguage,
  translateLanguageKey,
  TRANSLATE_IPC,
  TRANSLATE_LANGUAGES,
  type TranslateLanguage,
  type TranslatePrefs,
  type TranslateTabState
} from '@shared/translate'
import type { TabManager } from '../tabs'
import { listAgents } from '../ai'
import { readJson, writeJson } from '../bookmarks'
import { isIncognito } from '../incognito'
import { handle, on } from '../security'
import { baseLang, detectLanguage } from './lang'
import { buildPrompt, callAgent, parseReply, TranslateError } from './engine'
import { page, type Segment } from './pageScript'
import { getLanguage, onLanguageChange, t } from '../i18n'

/**
 * Page translation, like Chrome's: the toolbar offers 번역 when a page is in another language than
 * the target, the page's visible text nodes are translated in place (text only) by the AI panel's
 * agent, and 원문 보기 puts the original back. Right-click → 선택한 내용 번역 shows a popup.
 */

/** Most characters one page sends in all (first pass plus content added later): caps the cost. */
export const MAX_PAGE_CHARS =
  // Development only, to try the "partial" path on a short page without a large AI bill.
  (!app.isPackaged && Number(process.env.PPB_TRANSLATE_MAX_CHARS)) || 40_000
/** One AI call carries at most this many characters / segments. */
const CHUNK_CHARS = 3000
const CHUNK_SEGMENTS = 60
/** AI calls in flight at once for one page. */
const CONCURRENCY = 3
/** A selection longer than this is cut (the popup says so). */
const MAX_SELECTION = 5000
/** Characters of page text looked at to detect its language. */
const SAMPLE_CHARS = 2000
/** How often a translated page is checked for new content. */
const FOLLOW_MS = 2000
/** Shown when the agent's replies were never well-formed translations. */
const unreadableReply = (): string => t('translate.unreadableReply')
/** Translations remembered (per target language), so the same sentence isn't sent twice. */
const CACHE_SIZE = 20_000

interface Prefs {
  /** The target the user picked; unset, it follows the UI language (`currentTarget`). */
  target?: TranslateLanguage
  /** Agents the user agreed to send page text to (the notice is shown once per agent). */
  consented: AiAgentId[]
}

const prefsPath = (): string => join(app.getPath('userData'), 'translate.json')

function loadPrefs(): Prefs {
  const raw = readJson<Partial<Prefs>>(prefsPath(), {})
  const target = isTranslateLanguage(raw.target) ? raw.target : undefined
  const consented = Array.isArray(raw.consented) ? raw.consented.filter((a): a is AiAgentId => a === 'claude' || a === 'codex') : []
  return { target, consented }
}

let prefs: Prefs | null = null
const getPrefs = (): Prefs => (prefs ??= loadPrefs())

function savePrefs(next: Prefs): void {
  prefs = next
  try {
    writeJson(prefsPath(), next)
  } catch (err) {
    console.warn('[translate] could not save preferences:', err)
  }
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(TRANSLATE_IPC.prefsChanged, publicPrefs())
  }
}

/** The language pages are translated into: the user's pick, else the UI language's default. */
const currentTarget = (): TranslateLanguage => getPrefs().target ?? defaultTranslateTarget(getLanguage())
const publicPrefs = (): TranslatePrefs => ({ target: currentTarget() })
const languageLabel = (code: TranslateLanguage): string => t(translateLanguageKey(code))

/** The agent picked in the AI panel (reported by the UI), else the default one. */
let panelAgent: AiAgentId | null = null
const currentAgent = (): AiAgentId => panelAgent ?? listAgents().defaultAgent
const agentLabel = (agent: AiAgentId): string => (agent === 'codex' ? 'Codex' : 'Claude')

/** Remembered translations, oldest first. */
const cache = new Map<string, string>()
const cacheKey = (target: TranslateLanguage, text: string): string => `${target}\u0000${text}`
function remember(key: string, value: string): void {
  cache.delete(key)
  cache.set(key, value)
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value as string)
}

/** One translation of one page load; aborted by cancel, 원문 보기 or navigation. */
interface Job {
  abort: AbortController
  target: TranslateLanguage
  agent: AiAgentId
  /** Characters this page may still send. */
  budget: number
  /** Translating content added after the first pass. */
  following: boolean
  timer?: ReturnType<typeof setInterval>
}

interface TabEntry {
  state: TranslateTabState
  job?: Job
  detectTimer?: ReturnType<typeof setTimeout>
  /** Abort for a running selection translation. */
  selection?: AbortController
}

export class PageTranslator {
  private readonly entries = new Map<number, TabEntry>()
  private readonly stopFollowingLanguage: () => void

  constructor(
    private readonly tabs: TabManager,
    private readonly win: BrowserWindow
  ) {
    tabs.on('added', (id) => this.attach(id))
    tabs.on('removed', (id) => this.drop(id))
    for (const id of tabs.ids()) this.attach(id)
    // A target the user never picked follows the UI language.
    this.stopFollowingLanguage = onLanguageChange(() => {
      if (getPrefs().target) return
      if (!win.isDestroyed()) win.webContents.send(TRANSLATE_IPC.prefsChanged, publicPrefs())
      this.refreshOffers()
    })
  }

  state(tabId: number): TranslateTabState | null {
    return this.entries.get(tabId)?.state ?? null
  }

  dispose(): void {
    this.stopFollowingLanguage()
    for (const id of [...this.entries.keys()]) this.drop(id)
  }

  // ---- tabs ----

  private attach(id: number): void {
    const wc = this.tabs.webContentsOf(id)
    if (!wc || isIncognito(wc) || this.entries.has(id)) return
    this.entries.set(id, { state: { tabId: id, offer: false, status: 'idle' } })
    wc.on('did-start-navigation', (details) => {
      // A new document: whatever was translated is gone with the old one.
      if (details.isMainFrame && !details.isSameDocument) this.reset(id)
    })
    wc.on('did-stop-loading', () => this.scheduleDetect(id, 300))
    wc.on('did-navigate-in-page', (_e, _url, isMainFrame) => {
      if (isMainFrame) this.scheduleDetect(id, 800)
    })
    wc.on('context-menu', (_e, params) => this.contextMenu(id, wc, params))
  }

  private drop(id: number): void {
    const entry = this.entries.get(id)
    if (!entry) return
    this.stopJob(entry)
    entry.selection?.abort()
    clearTimeout(entry.detectTimer)
    this.entries.delete(id)
  }

  private reset(id: number): void {
    const entry = this.entries.get(id)
    if (!entry) return
    this.stopJob(entry)
    entry.selection?.abort()
    entry.state = { tabId: id, offer: false, status: 'idle' }
    this.emit(entry)
  }

  private stopJob(entry: TabEntry): void {
    if (!entry.job) return
    entry.job.abort.abort()
    clearInterval(entry.job.timer)
    entry.job = undefined
  }

  private emit(entry: TabEntry): void {
    if (!this.win.isDestroyed()) this.win.webContents.send(TRANSLATE_IPC.stateChanged, { ...entry.state })
  }

  private update(id: number, patch: Partial<TranslateTabState>): void {
    const entry = this.entries.get(id)
    if (!entry) return
    entry.state = { ...entry.state, ...patch }
    this.emit(entry)
  }

  /** A web page the user sees in a tab: not the new-tab page, an error screen or an internal page. */
  private translatable(id: number): WebContents | null {
    const info = this.tabs.getState().tabs.find((t) => t.id === id)
    const wc = this.tabs.webContentsOf(id)
    if (!info || !wc || wc.isDestroyed() || info.isNewTab || info.loadError) return null
    return /^https?:/i.test(wc.getURL()) ? wc : null
  }

  // ---- language detection ----

  private scheduleDetect(id: number, delay: number): void {
    const entry = this.entries.get(id)
    if (!entry) return
    clearTimeout(entry.detectTimer)
    entry.detectTimer = setTimeout(() => void this.detect(id), delay)
  }

  private async detect(id: number): Promise<void> {
    const entry = this.entries.get(id)
    if (!entry || entry.state.status !== 'idle') return
    const wc = this.translatable(id)
    let pageLang: string | null = null
    if (wc) {
      try {
        const sample = await page.sample(wc, SAMPLE_CHARS)
        pageLang = detectLanguage(sample.text, sample.lang)
      } catch {
        // The page refused scripts (an error page) or went away: nothing to offer.
      }
    }
    if (this.entries.get(id) !== entry || entry.state.status !== 'idle') return
    this.update(id, { pageLang: pageLang ?? undefined, offer: this.offers(pageLang) })
  }

  private offers(pageLang: string | null | undefined): boolean {
    return !!pageLang && pageLang !== 'und' && pageLang !== baseLang(currentTarget())
  }

  // ---- translating a page ----

  /** Translates the tab's page. Never throws: problems end up in the tab's state as `error`. */
  async start(id: number): Promise<void> {
    const entry = this.entries.get(id)
    if (!entry || entry.state.status === 'translating') return
    const wc = this.translatable(id)
    if (!wc) return this.update(id, { error: t('translate.notTranslatable') })
    const agent = currentAgent()
    if (!(await this.consent(agent))) return
    if (entry.state.status === 'translated') await this.restore(id)

    const target = currentTarget()
    const job: Job = { abort: new AbortController(), target, agent, budget: MAX_PAGE_CHARS, following: false }
    entry.job = job
    this.update(id, {
      status: 'translating',
      progress: 0,
      target,
      error: undefined,
      partial: false,
      failedPieces: 0
    })
    try {
      const { segments, more } = await page.collect(wc, job.budget)
      if (job.abort.signal.aborted) return
      if (segments.length === 0) {
        entry.job = undefined
        this.update(id, { status: 'idle', progress: undefined, error: t('translate.noText') })
        return
      }
      job.budget -= segments.reduce((n, [, t]) => n + t.length, 0)
      await page.observe(wc)
      const result = await this.translateSegments(id, wc, job, segments, true)
      if (job.abort.signal.aborted) return
      // Nothing made it onto the page (no AI, a limit, or replies that were never readable):
      // that's a failure, not a translated page. The original stays and 번역 comes back.
      if (result.applied === 0) {
        await page.restore(wc).catch(() => undefined)
        entry.job = undefined
        this.update(id, {
          status: 'idle',
          progress: undefined,
          failedPieces: 0,
          error: result.fatal ?? (result.failed ? unreadableReply() : t('translate.applyFailed'))
        })
        return
      }
      this.update(id, {
        status: 'translated',
        progress: undefined,
        partial: more,
        failedPieces: result.failed,
        error: result.fatal
      })
      if (!result.fatal) this.follow(id, wc, job)
      else entry.job = undefined
    } catch (err) {
      if (job.abort.signal.aborted) return
      entry.job = undefined
      await page.restore(wc).catch(() => undefined)
      this.update(id, { status: 'idle', progress: undefined, error: describe(err) })
    }
  }

  /** Stops a translation in progress, or leaves a translated page: the original text comes back. */
  async restore(id: number): Promise<void> {
    const entry = this.entries.get(id)
    if (!entry) return
    this.stopJob(entry)
    const wc = this.translatable(id)
    if (wc) await page.restore(wc).catch(() => undefined)
    this.update(id, {
      status: 'idle',
      progress: undefined,
      partial: false,
      failedPieces: 0,
      error: undefined,
      offer: this.offers(entry.state.pageLang)
    })
  }

  /**
   * Translates `segments` and writes them into the page as they arrive: cached ones at once, the
   * rest in chunks, a few at a time. A fatal error (no AI, limit, login) stops the remaining chunks.
   */
  private async translateSegments(
    id: number,
    wc: WebContents,
    job: Job,
    segments: Segment[],
    report: boolean
  ): Promise<{ applied: number; failed: number; fatal?: string }> {
    const signal = job.abort.signal
    // The same text often repeats (menus, buttons): ask once, write it everywhere.
    const idsByText = new Map<string, number[]>()
    for (const [segId, text] of segments) {
      const list = idsByText.get(text)
      if (list) list.push(segId)
      else idsByText.set(text, [segId])
    }
    const pairsFor = (text: string, translation: string): Segment[] =>
      (idsByText.get(text) ?? []).map((segId) => [segId, translation])

    const total = [...idsByText.keys()].reduce((n, t) => n + t.length, 0)
    let done = 0
    let applied = 0
    let failed = 0
    let fatal: string | undefined

    const cached: Segment[] = []
    const todo: string[] = []
    for (const text of idsByText.keys()) {
      const hit = cache.get(cacheKey(job.target, text))
      if (hit !== undefined) {
        cached.push(...pairsFor(text, hit))
        done += text.length
      } else todo.push(text)
    }
    if (cached.length) applied += await page.apply(wc, cached)

    const chunks: string[][] = []
    let chunk: string[] = []
    let size = 0
    for (const text of todo) {
      if (chunk.length && (size + text.length > CHUNK_CHARS || chunk.length >= CHUNK_SEGMENTS)) {
        chunks.push(chunk)
        chunk = []
        size = 0
      }
      chunk.push(text)
      size += text.length
    }
    if (chunk.length) chunks.push(chunk)

    const progress = (): void => {
      if (report && !signal.aborted) this.update(id, { progress: total ? Math.min(99, Math.round((done / total) * 100)) : 99 })
    }
    progress()

    let next = 0
    const worker = async (): Promise<void> => {
      while (next < chunks.length && !signal.aborted && !fatal) {
        const texts = chunks[next++]
        try {
          const translations = await translateTexts(job.agent, job.target, texts, signal)
          if (signal.aborted) return
          if (!translations) {
            failed += texts.reduce((n, t) => n + (idsByText.get(t)?.length ?? 0), 0)
          } else {
            const pairs: Segment[] = []
            texts.forEach((t, i) => {
              remember(cacheKey(job.target, t), translations[i])
              pairs.push(...pairsFor(t, translations[i]))
            })
            applied += await page.apply(wc, pairs)
          }
        } catch (err) {
          if (signal.aborted) return
          fatal = describe(err)
        }
        done += texts.reduce((n, t) => n + t.length, 0)
        progress()
      }
    }
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, chunks.length) }, worker))
    return { applied, failed, fatal }
  }

  /** Keeps translating what the page adds later (infinite scroll, opened sections), within the budget. */
  private follow(id: number, wc: WebContents, job: Job): void {
    job.timer = setInterval(async () => {
      if (job.following || job.abort.signal.aborted || wc.isDestroyed()) return
      job.following = true
      try {
        if (!(await page.takeDirty(wc))) return
        if (job.budget <= 0) {
          clearInterval(job.timer)
          this.update(id, { partial: true })
          return
        }
        const { segments, more } = await page.collect(wc, job.budget)
        if (job.abort.signal.aborted || segments.length === 0) {
          if (more) this.update(id, { partial: true })
          return
        }
        job.budget -= segments.reduce((n, [, t]) => n + t.length, 0)
        const result = await this.translateSegments(id, wc, job, segments, false)
        if (job.abort.signal.aborted) return
        const entry = this.entries.get(id)
        const patch: Partial<TranslateTabState> = {}
        if (more) patch.partial = true
        if (result.failed) patch.failedPieces = (entry?.state.failedPieces ?? 0) + result.failed
        if (result.fatal) {
          patch.error = result.fatal
          clearInterval(job.timer)
        }
        if (Object.keys(patch).length) this.update(id, patch)
      } catch {
        // The page navigated or refused the script; the next navigation resets everything.
      } finally {
        job.following = false
      }
    }, FOLLOW_MS)
  }

  // ---- consent ----

  /** The first time page text would go to an agent, say so and ask. The answer is remembered. */
  private async consent(agent: AiAgentId): Promise<boolean> {
    const p = getPrefs()
    if (p.consented.includes(agent)) return true
    const label = agentLabel(agent)
    const { response } = await dialog.showMessageBox(this.win, {
      type: 'info',
      buttons: [t('common.cancel'), t('translate.consentTranslate')],
      defaultId: 1,
      cancelId: 0,
      message: t('translate.consentMessage'),
      detail: t('translate.consentDetail', { agent: label })
    })
    if (response !== 1) return false
    savePrefs({ ...getPrefs(), consented: [...getPrefs().consented.filter((a) => a !== agent), agent] })
    return true
  }

  // ---- target language ----

  setTarget(target: TranslateLanguage): void {
    if (target === currentTarget() && getPrefs().target) return
    savePrefs({ ...getPrefs(), target })
    this.refreshOffers()
  }

  /** The target changed (picked, or the UI language moved an unpicked one): re-check which pages to offer. */
  refreshOffers(): void {
    for (const entry of this.entries.values()) {
      if (entry.state.status === 'idle') {
        entry.state = { ...entry.state, offer: this.offers(entry.state.pageLang) }
        this.emit(entry)
      }
    }
  }

  private languageMenu(): MenuItemConstructorOptions {
    const target = currentTarget()
    return {
      label: t('translate.targetLanguage'),
      submenu: TRANSLATE_LANGUAGES.map((l) => ({
        label: languageLabel(l.code),
        type: 'radio' as const,
        checked: l.code === target,
        click: () => this.setTarget(l.code)
      }))
    }
  }

  /** Page items shared by the toolbar menu and the right-click menu. */
  private pageItems(id: number): MenuItemConstructorOptions[] {
    const entry = this.entries.get(id)
    const status = entry?.state.status ?? 'idle'
    const target = languageLabel(currentTarget())
    if (status === 'translating') return [{ label: t('translate.cancelTranslation'), click: () => void this.restore(id) }]
    if (status === 'translated') {
      return [
        { label: t('translate.showOriginal'), click: () => void this.restore(id) },
        { label: t('translate.translateAgain', { language: target }), click: () => void this.start(id) }
      ]
    }
    return [{ label: t('translate.translatePageTo', { language: target }), enabled: !!this.translatable(id), click: () => void this.start(id) }]
  }

  /** The ▾ next to the toolbar's 번역 button (native, so it is drawn above the page). */
  showMenu(id: number, x: number, y: number): Promise<void> {
    return new Promise((resolve) => {
      Menu.buildFromTemplate([...this.pageItems(id), { type: 'separator' }, this.languageMenu()]).popup({
        window: this.win,
        x: Math.round(x),
        y: Math.round(y),
        callback: () => resolve()
      })
    })
  }

  // ---- right-click: translate the selection ----

  private contextMenu(id: number, wc: WebContents, params: Electron.ContextMenuParams): void {
    // Text fields (passwords included) keep their own behaviour: nothing typed there is sent.
    if (params.isEditable || params.formControlType === 'input-password') return
    const selection = params.selectionText.trim()
    const items: MenuItemConstructorOptions[] = []
    if (selection && this.translatable(id)) {
      items.push(
        { label: t('translate.translateSelection', { language: languageLabel(currentTarget()) }), click: () => void this.translateSelection(id, selection) },
        { label: t('common.copy'), click: () => wc.copy() }
      )
    } else if (selection) {
      items.push({ label: t('common.copy'), click: () => wc.copy() })
    }
    if (this.translatable(id)) {
      if (items.length) items.push({ type: 'separator' })
      items.push(...this.pageItems(id), this.languageMenu())
    }
    if (!items.length) return
    Menu.buildFromTemplate(items).popup({ window: this.win })
  }

  private async translateSelection(id: number, selected: string): Promise<void> {
    const entry = this.entries.get(id)
    const wc = this.translatable(id)
    if (!entry || !wc) return
    const agent = currentAgent()
    if (!(await this.consent(agent))) return
    entry.selection?.abort()
    const abort = new AbortController()
    entry.selection = abort
    const target = currentTarget()
    const text = selected.slice(0, MAX_SELECTION)
    const title = t('translate.popupTitle', { language: languageLabel(target), agent: agentLabel(agent) })
    const note = selected.length > MAX_SELECTION ? t('translate.selectionTruncated', { max: MAX_SELECTION }) : undefined
    try {
      await page.popup(wc, { state: 'loading', title })
      const key = cacheKey(target, text)
      let translation = cache.get(key)
      if (translation === undefined) {
        const result = await translateTexts(agent, target, [text], abort.signal)
        if (!result) throw new TranslateError(unreadableReply())
        translation = result[0]
        remember(key, translation)
      }
      if (abort.signal.aborted) return
      await page.popup(wc, { state: 'done', title, text: translation, note })
    } catch (err) {
      if (abort.signal.aborted) return
      await page.popup(wc, { state: 'error', title, text: describe(err) }).catch(() => undefined)
    } finally {
      if (entry.selection === abort) entry.selection = undefined
    }
  }
}

/** One AI call for `texts`, retried once if the reply isn't a well-formed answer. Null if it never is. */
async function translateTexts(
  agent: AiAgentId,
  target: TranslateLanguage,
  texts: string[],
  signal: AbortSignal
): Promise<string[] | null> {
  const prompt = buildPrompt(target, texts)
  for (let attempt = 0; attempt < 2; attempt++) {
    const reply = await callAgent(agent, prompt, signal)
    const parsed = parseReply(reply, texts)
    if (parsed) return parsed
  }
  return null
}

function describe(err: unknown): string {
  if (err instanceof TranslateError) return err.message
  const message = err instanceof Error ? err.message : String(err)
  return t('translate.unexpectedError', { message: message.slice(0, 160) })
}

/** IPC for the UI window (toolbar button). `get` returns the translator of the window that asks. */
export function registerTranslateIpc(forWindow: (sender: WebContents) => PageTranslator | null): void {
  const get = (sender: WebContents): PageTranslator | null => isIncognito(sender) ? null : forWindow(sender)
  const tabId = (v: unknown): number | null => (Number.isInteger(v) ? (v as number) : null)
  handle(TRANSLATE_IPC.state, (e, id: unknown) => {
    const t = tabId(id)
    return t === null ? null : (get(e.sender)?.state(t) ?? null)
  })
  handle(TRANSLATE_IPC.prefs, () => publicPrefs())
  handle(TRANSLATE_IPC.start, (e, id: unknown) => {
    const t = tabId(id)
    if (t !== null) return get(e.sender)?.start(t)
  })
  handle(TRANSLATE_IPC.cancel, (e, id: unknown) => {
    const t = tabId(id)
    if (t !== null) return get(e.sender)?.restore(t)
  })
  handle(TRANSLATE_IPC.restore, (e, id: unknown) => {
    const t = tabId(id)
    if (t !== null) return get(e.sender)?.restore(t)
  })
  handle(TRANSLATE_IPC.menu, (e, id: unknown, x: unknown, y: unknown) => {
    const t = tabId(id)
    if (t !== null && typeof x === 'number' && typeof y === 'number') return get(e.sender)?.showMenu(t, x, y)
  })
  on(TRANSLATE_IPC.setAgent, (e, agent: unknown) => {
    if (isIncognito(e.sender)) return
    if (agent === 'claude' || agent === 'codex') panelAgent = agent
  })
}
