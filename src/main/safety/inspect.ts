import type { RiskKind } from '@shared/types'

/**
 * What PPB sees at the spot an agent is about to click or type, read from the live page in an
 * isolated world (the page's own scripts can't fake it by patching DOM prototypes).
 */
export interface TargetInfo {
  /** Origin of the frame holding the element. */
  origin: string
  /** A cross-origin frame PPB can't look into, by its src origin. */
  crossFrame?: string
  tag: string
  /** Lowercased `type` of an input/button. */
  type: string
  role: string
  /** Visible label: aria-label, value, text, title or alt (trimmed). */
  text: string
  /** Short own text of a non-interactive element (a scripted `<div>` button). */
  ownText: string
  interactive: boolean
  href: string
  download: boolean
  submit: boolean
  inForm: boolean
  formMethod: string
  formAction: string
  formHasPassword: boolean
  /** Label of the form's default submit button, for Enter in a field. */
  formSubmitText: string
  password: boolean
  card: boolean
  editable: boolean
  multiline: boolean
  /** placeholder / aria-label of a text field. */
  fieldLabel: string
  /** name or id, to recognise the same field again. */
  key: string
}

/**
 * Runs in the page (isolated world). `mode` is `point` (the element under x,y, through open shadow
 * roots and same-origin frames) or `focus` (the focused element). Returns TargetInfo as JSON.
 */
export const INSPECT_SOURCE = String(function inspect(mode: string, x: number, y: number): string {
  const clean = (s: unknown, max = 120): string =>
    String(s ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, max)
  const srcOrigin = (frame: Element): string => {
    try {
      return new URL((frame as HTMLIFrameElement).src || 'about:blank', location.href).origin
    } catch {
      return 'unknown'
    }
  }
  let doc: Document = document
  let el: Element | null = null
  let crossFrame = ''
  if (mode === 'point') {
    let px = x
    let py = y
    for (let depth = 0; depth < 10; depth++) {
      let e = doc.elementFromPoint(px, py)
      while (e && e.shadowRoot) {
        const inner = e.shadowRoot.elementFromPoint(px, py)
        if (!inner || inner === e) break
        e = inner
      }
      if (!e) break
      el = e
      if (e.tagName === 'IFRAME' || e.tagName === 'FRAME') {
        let inner: Document | null = null
        try {
          inner = (e as HTMLIFrameElement).contentDocument
        } catch {
          inner = null
        }
        if (!inner) {
          crossFrame = srcOrigin(e)
          break
        }
        const r = e.getBoundingClientRect()
        px -= r.left + (e as HTMLElement).clientLeft
        py -= r.top + (e as HTMLElement).clientTop
        doc = inner
        continue
      }
      break
    }
  } else {
    let a: Element | null = document.activeElement
    for (let depth = 0; depth < 10 && a; depth++) {
      if (a.shadowRoot && a.shadowRoot.activeElement) {
        a = a.shadowRoot.activeElement
        continue
      }
      if (a.tagName === 'IFRAME' || a.tagName === 'FRAME') {
        let inner: Document | null = null
        try {
          inner = (a as HTMLIFrameElement).contentDocument
        } catch {
          inner = null
        }
        if (!inner) {
          crossFrame = srcOrigin(a)
          break
        }
        doc = inner
        if (!inner.activeElement || inner.activeElement === inner.body) break
        a = inner.activeElement
        continue
      }
      break
    }
    el = a
  }

  const origin = (doc.defaultView ?? window).location.origin
  const INTERACTIVE =
    'a[href],button,input,select,textarea,summary,label,[role=button],[role=link],[role=menuitem],[role=option],' +
    '[role=tab],[role=checkbox],[role=switch],[contenteditable=""],[contenteditable=true],[onclick]'
  const hit = el && el.closest ? el.closest(INTERACTIVE) : null
  let target: Element | null = hit ?? el
  // A <label> acts for its control.
  if (target && target.tagName === 'LABEL' && (target as HTMLLabelElement).control) {
    target = (target as HTMLLabelElement).control
  }
  const t = target as (HTMLElement & Partial<HTMLInputElement & HTMLButtonElement>) | null
  const tag = t ? t.tagName.toLowerCase() : ''
  const type = t ? String(t.getAttribute('type') ?? (tag === 'button' ? 'submit' : '')).toLowerCase() : ''
  const label = (n: HTMLElement | null): string => {
    if (!n) return ''
    const img = n.querySelector?.('img[alt]')
    return clean(
      n.getAttribute('aria-label') ||
        (n.tagName === 'INPUT' ? (n as HTMLInputElement).value : '') ||
        n.innerText ||
        n.textContent ||
        n.getAttribute('title') ||
        (img && img.getAttribute('alt')) ||
        ''
    )
  }
  const form = t ? ((t as HTMLInputElement).form ?? t.closest('form')) : null
  const submit = !!t && !!form && ((tag === 'button' && type === 'submit') || (tag === 'input' && (type === 'submit' || type === 'image')))
  const formButton = form?.querySelector<HTMLElement>('button:not([type]),button[type=submit],input[type=submit],input[type=image]') ?? null
  const link = t?.closest('a[href]') as HTMLAnchorElement | null
  const autocomplete = String(t?.getAttribute('autocomplete') ?? '').toLowerCase()
  const nameish = `${t?.getAttribute('name') ?? ''} ${t?.id ?? ''}`
  const own = el && !hit && 'innerText' in el ? clean((el as HTMLElement).innerText, 60) : ''
  const info = {
    origin,
    crossFrame: crossFrame || undefined,
    tag,
    type,
    role: String(t?.getAttribute('role') ?? ''),
    text: label(t),
    ownText: own.length <= 40 ? own : '',
    interactive: !!hit,
    href: link ? link.href : '',
    download: !!link && link.hasAttribute('download'),
    submit,
    inForm: !!form,
    formMethod: form ? String(t?.getAttribute('formmethod') || form.getAttribute('method') || 'get').toLowerCase() : '',
    formAction: form ? ((submit && (t as HTMLButtonElement).formAction) || form.action || '') : '',
    formHasPassword: !!form?.querySelector('input[type=password]'),
    formSubmitText: label(formButton),
    password: tag === 'input' && (type === 'password' || autocomplete.includes('password')),
    card: autocomplete.startsWith('cc-') || /card.?num|cc.?num|cvc|cvv|security.?code/i.test(nameish),
    editable:
      !!t && (t.isContentEditable || tag === 'textarea' || (tag === 'input' && !/^(button|submit|reset|image|checkbox|radio|file|range|color)$/.test(type))),
    multiline: !!t && (t.isContentEditable || tag === 'textarea'),
    fieldLabel: clean(t?.getAttribute('placeholder') || t?.getAttribute('aria-label') || ''),
    key: clean(nameish, 80)
  }
  return JSON.stringify(info)
})

/** A risky action as PPB describes it to the user. */
export interface Risk {
  kind: RiskKind
  title: string
  reason: string
  origin: string
  target?: string
  details?: string[]
  /** Identifies "the same action" so an approval covers the agent's retry of it. */
  key: string
  /** For `navigate`: the site that becomes allowed for the conversation when approved. */
  site?: string
}

// Labels of controls that commit something. Matched against what the page shows, not the agent's words.
const PAY = /결제|구매|주문|구입|지불|송금|이체|후원|기부|충전|구독|pay\b|payment|checkout|check out|buy|purchase|place (your )?order|order now|donate|subscribe|transfer/i
const SEND = /보내기|전송|발송|게시|등록|올리기|작성 ?완료|답장|답글|댓글|\bsend\b|\bpost\b|publish|tweet|reply|comment/i
const LOGIN = /로그인|log ?in|sign ?in|인증하기|\bverify\b/i
const DELETE = /삭제|탈퇴|해지|\bdelete\b|deactivate|close account|remove account/i
const DOWNLOAD = /다운로드|내려받기|download/i
const MESSAGE_FIELD = /메시지|메세지|댓글|답장|답글|채팅|message|comment|reply|chat|write|tweet|post/i

const KIND_LABEL: Record<RiskKind, string> = {
  payment: '결제·구매',
  send: '메시지·글 전송',
  login: '로그인',
  password: '비밀번호 입력',
  submit: '폼 제출',
  delete: '삭제·해지',
  upload: '파일 업로드',
  download: '파일 다운로드',
  dialog: '확인 대화상자 수락',
  frame: '다른 사이트 프레임 조작',
  script: '페이지 스크립트 실행',
  navigate: '새 사이트로 이동'
}

export function kindLabel(kind: RiskKind): string {
  return KIND_LABEL[kind]
}

const quote = (s: string): string => (s ? `'${s.length > 60 ? s.slice(0, 60) + '…' : s}'` : '')

function originOf(url: string): string {
  try {
    return new URL(url).origin
  } catch {
    return ''
  }
}

/** By the words on a control, which kind of commit it is (or null). */
function byLabel(text: string): RiskKind | null {
  if (PAY.test(text)) return 'payment'
  if (DELETE.test(text)) return 'delete'
  if (SEND.test(text)) return 'send'
  if (LOGIN.test(text)) return 'login'
  return null
}

function elementName(t: TargetInfo): string {
  const what =
    t.tag === 'a' ? '링크' : t.tag === 'button' || t.role === 'button' || t.submit ? '버튼' : t.tag === 'input' ? '입력란' : '요소'
  return `${quote(t.text || t.ownText) || '이름 없는'} ${what}`
}

/** Submitting a form, by click or Enter: what it commits, or null for a plain search-like GET form. */
function formRisk(t: TargetInfo, label: string, how: string): Risk | null {
  const action = t.formAction
  const target = action && originOf(action) !== t.origin ? originOf(action) || action : undefined
  const base = { origin: t.origin, target, key: `form|${t.origin}|${action}|${label}` }
  if (t.formHasPassword) return { ...base, kind: 'login', title: `로그인 폼 제출 (${how})`, reason: '비밀번호 칸이 있는 폼 제출' }
  const kind = byLabel(label)
  if (kind) return { ...base, kind, title: `${quote(label)} 제출 (${how})`, reason: `제출 버튼 문구가 ${KIND_LABEL[kind]}로 보임` }
  if (t.formMethod === 'post') return { ...base, kind: 'submit', title: `폼 제출 (${how})${label ? ` · ${quote(label)}` : ''}`, reason: 'POST 폼 제출 (서버에 데이터를 보냄)' }
  // GET forms are searches and filters: the result is just a page to look at.
  return null
}

/** A mouse press at a point. */
export function clickRisk(t: TargetInfo): Risk | null {
  if (t.crossFrame) {
    return {
      kind: 'frame',
      title: `다른 사이트(${t.crossFrame}) 프레임 안 클릭`,
      reason: 'PPB가 안을 볼 수 없는 다른 출처 프레임이라 무엇을 누르는지 확인할 수 없음 (결제·로그인 위젯일 수 있음)',
      origin: t.origin,
      target: t.crossFrame,
      key: `frame|${t.crossFrame}`
    }
  }
  if (t.tag === 'input' && t.type === 'file') return null // the chooser opens; the upload itself is checked
  if (t.href && !t.submit) {
    if (t.download || DOWNLOAD.test(t.text)) {
      return {
        kind: 'download',
        title: `${elementName(t)} 클릭 (다운로드)`,
        reason: t.download ? 'download 속성이 있는 링크' : '다운로드 링크로 보임',
        origin: t.origin,
        target: originOf(t.href) !== t.origin ? originOf(t.href) : undefined,
        details: [t.href],
        key: `download|${t.href}`
      }
    }
    return null // a plain link is a navigation
  }
  if (t.submit) return formRisk(t, t.text, '클릭')
  const label = t.interactive ? t.text : t.ownText
  const kind = label ? byLabel(label) : null
  if (kind) {
    return {
      kind,
      title: `${elementName(t)} 클릭`,
      reason: `버튼 문구가 ${KIND_LABEL[kind]}로 보임`,
      origin: t.origin,
      key: `click|${t.origin}|${t.tag}|${label}`
    }
  }
  if (DOWNLOAD.test(label)) {
    return { kind: 'download', title: `${elementName(t)} 클릭`, reason: '다운로드 버튼으로 보임', origin: t.origin, key: `download|${t.origin}|${label}` }
  }
  return null
}

/** Typing text (insertText or a printable key) into the focused element. */
export function typeRisk(t: TargetInfo): Risk | null {
  if (t.crossFrame) {
    return {
      kind: 'frame',
      title: `다른 사이트(${t.crossFrame}) 프레임에 입력`,
      reason: 'PPB가 안을 볼 수 없는 다른 출처 프레임 (카드·로그인 입력일 수 있음)',
      origin: t.origin,
      target: t.crossFrame,
      key: `frame-type|${t.crossFrame}`
    }
  }
  if (t.password) {
    return {
      kind: 'password',
      title: `비밀번호 칸에 입력${t.fieldLabel ? ` · ${quote(t.fieldLabel)}` : ''}`,
      reason: 'type=password 입력란',
      origin: t.origin,
      key: `password|${t.origin}|${t.key}`
    }
  }
  if (t.card) {
    return {
      kind: 'payment',
      title: `카드 정보 칸에 입력${t.fieldLabel ? ` · ${quote(t.fieldLabel)}` : ''}`,
      reason: '카드 번호·보안 코드 입력란 (autocomplete cc-*)',
      origin: t.origin,
      key: `card|${t.origin}|${t.key}`
    }
  }
  return null
}

/** Enter (or Space) on the focused element. */
export function keyRisk(t: TargetInfo, key: 'Enter' | ' '): Risk | null {
  if (t.crossFrame) return typeRisk(t)
  // On a button or link the key activates it like a click.
  if (t.tag === 'button' || t.tag === 'a' || t.role === 'button' || t.role === 'link' || t.submit) return clickRisk(t)
  if (key !== 'Enter') return null
  if (t.multiline) {
    return {
      kind: 'send',
      title: `입력란에서 Enter${t.fieldLabel ? ` · ${quote(t.fieldLabel)}` : ''}`,
      reason: '여러 줄 입력란(채팅·댓글 등)에서는 Enter가 바로 전송할 수 있음',
      origin: t.origin,
      key: `enter|${t.origin}|${t.key}|${t.fieldLabel}`
    }
  }
  if (t.inForm && t.editable) return formRisk(t, t.formSubmitText, 'Enter')
  if (t.editable && MESSAGE_FIELD.test(t.fieldLabel)) {
    return {
      kind: 'send',
      title: `메시지 입력란에서 Enter · ${quote(t.fieldLabel)}`,
      reason: '메시지·댓글 입력란의 Enter는 전송일 수 있음',
      origin: t.origin,
      key: `enter|${t.origin}|${t.key}|${t.fieldLabel}`
    }
  }
  return null
}
