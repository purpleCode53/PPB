/// <reference lib="dom" />
/// <reference types="vite/client" />
import { nativeTheme, type WebContents } from 'electron'
import type { BaseTheme } from '@shared/theme'
import themeCss from '../../renderer/src/theme.css?raw'
import { t } from '../i18n'

/**
 * The page side of translation. It runs in its own isolated world (like an extension's content
 * script): it shares the page's DOM but none of its JavaScript, so page scripts can't see or call
 * it. It only ever changes text nodes' `data` (never markup), and keeps each original to put back.
 */

/** Isolated world for translation; Electron's own preload world is 999. */
const WORLD_ID = 1077

/** A piece of page text to translate: [id, text without surrounding whitespace]. */
export type Segment = [number, string]

export interface CollectResult {
  segments: Segment[]
  /** More text was left on the page than `maxChars` allowed. */
  more: boolean
}

export interface PageSample {
  lang: string
  text: string
}

export interface PopupContent {
  state: 'loading' | 'done' | 'error'
  title: string
  text?: string
  note?: string
}

/** The popup's own words, in the UI language (filled in by `page.popup`). */
interface PopupLabels {
  close: string
  copy: string
  copied: string
  translating: string
}

/**
 * Self-contained: serialized with `toString()` and run in the page, so it must not use anything
 * from outside its own body.
 */
function pageAgent(palette: string): void {
  const w = window as unknown as { __ppbTranslate?: unknown }
  if (w.__ppbTranslate) return

  // Never translated: code, scripts and styles, form controls, editable areas, and what the page
  // marks as not-to-translate. Text inside a form with a password field (a login form) isn't sent either.
  const SKIP =
    'script,style,noscript,template,pre,code,kbd,samp,var,textarea,input,select,option,svg,math,iframe,object,embed,canvas,' +
    '[contenteditable]:not([contenteditable="false"]),[translate="no"],.notranslate,[aria-hidden="true"]'
  /** One text node longer than this is left alone (a data dump, not prose). */
  const MAX_SEGMENT = 3000
  const LETTER = /\p{L}/u

  interface Rec {
    id: number
    node: Text
    orig: string
    lead: string
    trail: string
    tr: string | null
    /** What the node should hold now; anything else means the page changed it since. */
    cur: string
  }
  let recs: Rec[] = []
  let byNode = new WeakMap<Text, Rec>()
  let dirty = false
  let observer: MutationObserver | null = null

  function walk(each: (node: Text, skipped: (el: Element) => boolean) => boolean): void {
    const body = document.body
    if (!body) return
    const cache = new Map<Element, boolean>()
    const skipped = (el: Element): boolean => {
      let r = cache.get(el)
      if (r === undefined) {
        r = !!el.closest(SKIP)
        if (!r) {
          const form = el.closest('form')
          r = !!form && !!form.querySelector('input[type="password"]')
        }
        if (!r) {
          const v = el as Element & { checkVisibility?: (o?: object) => boolean }
          r = typeof v.checkVisibility === 'function' ? !v.checkVisibility({ visibilityProperty: true }) : el.getClientRects().length === 0
        }
        cache.set(el, r)
      }
      return r
    }
    const tw = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    for (let n = tw.nextNode(); n; n = tw.nextNode()) if (!each(n as Text, skipped)) break
  }

  function eligible(node: Text, skipped: (el: Element) => boolean): boolean {
    const parent = node.parentElement
    return !!parent && LETTER.test(node.data) && !skipped(parent)
  }

  const api = {
    /** `<html lang>` and up to `max` characters of visible text, for language detection. */
    sample(max: number): { lang: string; text: string } {
      let text = ''
      walk((node, skipped) => {
        if (eligible(node, skipped)) text += node.data.trim() + ' '
        return text.length < max
      })
      return { lang: document.documentElement.lang || '', text: text.slice(0, max) }
    },

    /** Text nodes not yet translated (or changed by the page since), up to `maxChars` characters. */
    collect(maxChars: number): { segments: [number, string][]; more: boolean } {
      const segments: [number, string][] = []
      let chars = 0
      let more = false
      walk((node, skipped) => {
        const known = byNode.get(node)
        if (known && node.data === known.cur) return true
        if (!eligible(node, skipped)) return true
        const core = node.data.trim()
        if (core.length > MAX_SEGMENT) return true
        if (chars + core.length > maxChars) {
          more = true
          return false
        }
        const rec: Rec = known ?? { id: recs.length, node, orig: '', lead: '', trail: '', tr: null, cur: '' }
        rec.orig = node.data
        rec.cur = node.data
        rec.tr = null
        rec.lead = /^\s*/.exec(node.data)![0]
        rec.trail = /\s*$/.exec(node.data)![0]
        if (!known) {
          recs.push(rec)
          byNode.set(node, rec)
        }
        segments.push([rec.id, core])
        chars += core.length
        return true
      })
      return { segments, more }
    },

    /** Puts translations in place, as text only. Nodes the page changed meanwhile are skipped. */
    apply(pairs: [number, string][]): number {
      let applied = 0
      for (const [id, text] of pairs) {
        const rec = recs[id]
        if (!rec || rec.node.data !== rec.orig || typeof text !== 'string') continue
        rec.tr = rec.lead + text + rec.trail
        rec.node.data = rec.tr
        rec.cur = rec.tr
        applied++
      }
      return applied
    },

    /** Puts every original back and forgets the translation. */
    restore(): number {
      observer?.disconnect()
      observer = null
      dirty = false
      let restored = 0
      for (const rec of recs) {
        if (rec.tr !== null && rec.node.data === rec.tr) {
          rec.node.data = rec.orig
          restored++
        }
      }
      recs = []
      byNode = new WeakMap()
      return restored
    },

    /** Starts noting DOM changes, so content added later can be translated too. */
    observe(): void {
      if (observer || !document.body) return
      observer = new MutationObserver(() => {
        dirty = true
      })
      observer.observe(document.body, { childList: true, subtree: true, characterData: true })
    },

    /** Whether the DOM changed since the last call. */
    takeDirty(): boolean {
      const d = dirty
      dirty = false
      return d
    },

    ...makePopup()
  }
  w.__ppbTranslate = api

  /** The selection-translation popup: a closed shadow root next to the selection, text only. */
  function makePopup() {
    let host: HTMLElement | null = null
    let parts: { title: HTMLElement; body: HTMLElement; note: HTMLElement; copy: HTMLButtonElement; x: HTMLButtonElement } | null = null
    let text = ''
    let labels: PopupLabels = { close: '', copy: '', copied: '', translating: '' }
    let cleanup: (() => void) | null = null

    const close = (): void => {
      cleanup?.()
      cleanup = null
      host?.remove()
      host = null
      parts = null
    }

    const create = (): void => {
      const range = getSelection()?.rangeCount ? getSelection()!.getRangeAt(0) : null
      const rect = range?.getBoundingClientRect()
      host = document.createElement('div')
      host.setAttribute('translate', 'no')
      host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;left:0;top:0;'
      const root = host.attachShadow({ mode: 'closed' })
      const style = document.createElement('style')
      style.textContent = `${palette}
        .box{box-sizing:border-box;width:min(380px,calc(100vw - 16px));font:13px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
          color:var(--text);background:var(--bg-elev);border:1px solid var(--border);border-radius:10px;box-shadow:var(--shadow-popover);overflow:hidden}
        .head{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--bg-hover);font-weight:600;font-size:12px;color:var(--text-dim)}
        .head span{flex:1}
        .body{padding:10px 12px;max-height:260px;overflow:auto;white-space:pre-wrap;word-break:break-word;user-select:text;-webkit-user-select:text;cursor:text}
        .body.muted{color:var(--text-dim)}
        .body.error{color:var(--danger)}
        .foot{display:flex;align-items:center;gap:8px;padding:6px 10px 8px}
        .foot .note{flex:1;font-size:11px;color:var(--text-dim)}
        button{font:inherit;font-size:12px;border:1px solid var(--border);background:var(--bg-subtle);color:inherit;border-radius:6px;padding:3px 10px;cursor:pointer}
        button:hover{background:var(--bg-hover)}
        button.x{border:none;background:none;font-size:15px;line-height:1;padding:2px 6px}`
      const box = document.createElement('div')
      box.className = 'box'
      box.setAttribute('role', 'dialog')
      const head = document.createElement('div')
      head.className = 'head'
      const title = document.createElement('span')
      const x = document.createElement('button')
      x.className = 'x'
      x.textContent = '×'
      x.addEventListener('click', close)
      head.append(title, x)
      const body = document.createElement('div')
      body.className = 'body'
      const foot = document.createElement('div')
      foot.className = 'foot'
      const note = document.createElement('span')
      note.className = 'note'
      const copy = document.createElement('button')
      copy.addEventListener('click', () => {
        const done = (): void => {
          copy.textContent = labels.copied
          setTimeout(() => (copy.textContent = labels.copy), 1500)
        }
        const fallback = (): void => {
          const area = document.createElement('textarea')
          area.value = text
          area.style.cssText = 'position:fixed;opacity:0;'
          root.append(area)
          area.select()
          const ok = document.execCommand('copy')
          area.remove()
          if (ok) done()
        }
        if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, fallback)
        else fallback()
      })
      foot.append(note, copy)
      box.append(head, body, foot)
      root.append(style, box)
      document.documentElement.append(host)
      parts = { title, body, note, copy, x }

      // Below the selection, or above it when there's no room; always inside the viewport.
      const place = (): void => {
        if (!host) return
        const size = host.getBoundingClientRect()
        const r = rect && (rect.width || rect.height) ? rect : new DOMRect(innerWidth / 2 - size.width / 2, 60, 0, 0)
        let top = r.bottom + 8
        if (top + size.height > innerHeight - 8) top = Math.max(8, r.top - 8 - size.height)
        const left = Math.min(Math.max(8, r.left), Math.max(8, innerWidth - size.width - 8))
        host.style.left = `${left}px`
        host.style.top = `${top}px`
      }
      requestAnimationFrame(place)
      const onKey = (e: KeyboardEvent): void => {
        if (e.key === 'Escape') close()
      }
      const onDown = (e: MouseEvent): void => {
        if (host && !e.composedPath().includes(host)) close()
      }
      document.addEventListener('keydown', onKey, true)
      document.addEventListener('mousedown', onDown, true)
      cleanup = () => {
        document.removeEventListener('keydown', onKey, true)
        document.removeEventListener('mousedown', onDown, true)
      }
    }

    function popup(content: PopupContent | null, base: BaseTheme, words: PopupLabels): void {
      if (!content) return close()
      labels = words
      if (!host || !host.isConnected) {
        close()
        create()
      }
      setPopupTheme(base)
      const p = parts!
      p.title.textContent = content.title
      p.x.title = labels.close
      p.copy.textContent = labels.copy
      text = content.state === 'done' ? (content.text ?? '') : ''
      p.body.textContent = content.state === 'loading' ? labels.translating : (content.text ?? '')
      p.body.className = content.state === 'done' ? 'body' : content.state === 'error' ? 'body error' : 'body muted'
      p.note.textContent = content.note ?? ''
      p.copy.style.display = content.state === 'done' ? '' : 'none'
    }
    function setPopupTheme(base: BaseTheme): void {
      const box = parts?.body.parentElement
      if (box) box.dataset.theme = base
    }
    return { popup, setPopupTheme }
  }
}

const AGENT_SOURCE = `(${pageAgent.toString()})(${JSON.stringify(themeCss.replaceAll(':root', '.box'))});`

/** Runs `call` (an expression on `api`) in the translation world, installing the agent first if needed. */
async function run<T>(wc: WebContents, call: string): Promise<T> {
  const code = `${AGENT_SOURCE}\n(() => { const api = window.__ppbTranslate; return ${call}; })()`
  return (await wc.executeJavaScriptInIsolatedWorld(WORLD_ID, [{ code }])) as T
}

// Arguments go in as JSON, which is a valid JS expression: nothing page-supplied is ever spliced as code.
const arg = (v: unknown): string => JSON.stringify(v)

const popupPages = new Set<WebContents>()

export function updateTranslationPopupTheme(base: BaseTheme): void {
  for (const wc of popupPages) {
    void run<void>(wc, `api.setPopupTheme(${arg(base)})`).catch(() => undefined)
  }
}

export const page = {
  sample: (wc: WebContents, max: number) => run<PageSample>(wc, `api.sample(${arg(max)})`),
  collect: (wc: WebContents, maxChars: number) => run<CollectResult>(wc, `api.collect(${arg(maxChars)})`),
  apply: (wc: WebContents, pairs: Segment[]) => run<number>(wc, `api.apply(${arg(pairs)})`),
  restore: (wc: WebContents) => run<number>(wc, 'api.restore()'),
  observe: (wc: WebContents) => run<void>(wc, 'api.observe()'),
  takeDirty: (wc: WebContents) => run<boolean>(wc, 'api.takeDirty()'),
  popup: (wc: WebContents, content: PopupContent | null) => {
    if (content && !popupPages.has(wc)) {
      const forget = (): void => {
        popupPages.delete(wc)
        wc.off('did-navigate', forget)
        wc.off('destroyed', forget)
      }
      popupPages.add(wc)
      wc.once('did-navigate', forget)
      wc.once('destroyed', forget)
    }
    const base = nativeTheme.shouldUseDarkColors ? 'dark' : 'light'
    const labels: PopupLabels = {
      close: t('common.close'),
      copy: t('common.copy'),
      copied: t('common.copied'),
      translating: t('translate.translating')
    }
    return run<void>(wc, `api.popup(${arg(content)}, ${arg(base)}, ${arg(labels)})`)
  }
}
