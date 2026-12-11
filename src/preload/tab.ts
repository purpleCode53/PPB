import { ipcRenderer } from 'electron'
import { IPC } from '@shared/types'

/**
 * Preload for web pages in tabs. Runs in an isolated world: nothing here is reachable from the
 * page's scripts, and nothing is exposed to them.
 *
 * Password manager, page side:
 * - Under a login field it lists the usernames saved for this site; the password is fetched and
 *   filled only when the user picks one.
 * - When a login is submitted, it reports the username and password so the browser can offer to
 *   save them. The main process decides the site from the frame URL, not from anything sent here.
 */

interface LoginRef {
  id: string
  username: string
}

const isWebPage = location.protocol === 'https:' || location.protocol === 'http:'
// Top frame only: the main process ignores subframes anyway.
const isTopFrame = window === window.top

if (isWebPage && isTopFrame) {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true })
  else start()
}

function start(): void {
  scan()
  // Login forms rendered later by scripts (SPAs, modals).
  let timer: number | undefined
  new MutationObserver(() => {
    window.clearTimeout(timer)
    timer = window.setTimeout(scan, 300)
  }).observe(document.documentElement, { childList: true, subtree: true })

  document.addEventListener('submit', (e) => reportFrom(e.target), true)
  document.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Enter' && e.target instanceof HTMLInputElement) reportFrom(e.target)
    },
    true
  )
  document.addEventListener('click', (e) => {
    const button = submitLike(e.target)
    if (button) reportFrom(button)
  }, true)
}

// ---- Finding login fields ----

const TEXT_TYPES = new Set(['text', 'email', 'tel', ''])

function visible(el: HTMLElement): boolean {
  return el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'
}

function passwordFields(root: ParentNode): HTMLInputElement[] {
  return [...root.querySelectorAll<HTMLInputElement>('input[type="password"]')].filter(
    (el) => visible(el) && !el.disabled
  )
}

/** The username box that goes with a password box: the last visible text field before it. */
function usernameFor(password: HTMLInputElement): HTMLInputElement | null {
  const scope = password.form ?? document
  const fields = [...scope.querySelectorAll<HTMLInputElement>('input')]
  let found: HTMLInputElement | null = null
  for (const el of fields) {
    if (el === password) break
    const type = (el.getAttribute('type') ?? '').toLowerCase()
    if (TEXT_TYPES.has(type) && visible(el) && !el.disabled) found = el
  }
  return found
}

// ---- Saved logins: list under the field, fill on pick ----

/**
 * Asked on every focus, not cached: the list is empty while an AI agent drives the tabs, and comes
 * back once it is done.
 */
interface SavedLogins {
  logins: LoginRef[]
  /** The list's text in the UI language. */
  labels: { heading: string; noUsername: string }
}

function savedLogins(): Promise<SavedLogins> {
  const none: SavedLogins = { logins: [], labels: { heading: '', noUsername: '' } }
  return ipcRenderer.invoke(IPC.pwTabQuery).then((r: SavedLogins | null) => (Array.isArray(r?.logins) ? r : none), () => none)
}

const attached = new WeakSet<HTMLInputElement>()

function scan(): void {
  for (const password of passwordFields(document)) {
    const username = usernameFor(password)
    for (const field of [username, password]) {
      if (!field || attached.has(field)) continue
      attached.add(field)
      field.addEventListener('focus', () => void showList(field, password, username))
      field.addEventListener('blur', () => window.setTimeout(hideList, 150))
      field.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') hideList()
      })
    }
  }
}

let list: { host: HTMLElement; anchor: HTMLInputElement } | null = null

async function showList(
  anchor: HTMLInputElement,
  password: HTMLInputElement,
  username: HTMLInputElement | null
): Promise<void> {
  const { logins, labels } = await savedLogins()
  if (!logins.length || document.activeElement !== anchor) return
  hideList()

  const host = document.createElement('div')
  // Closed shadow root: the page can't reach into the list.
  const root = host.attachShadow({ mode: 'closed' })
  const r = anchor.getBoundingClientRect()
  Object.assign(host.style, {
    position: 'fixed',
    left: `${Math.round(r.left)}px`,
    top: `${Math.round(r.bottom + 2)}px`,
    zIndex: '2147483647',
    width: `${Math.max(240, Math.round(r.width))}px`
  })
  root.innerHTML = `
    <style>
      .box { font: 13px -apple-system, BlinkMacSystemFont, sans-serif; color: #1f2328; background: #fff;
             border: 1px solid #d0d4da; border-radius: 8px; box-shadow: 0 6px 20px rgba(16,24,40,.16);
             padding: 4px; }
      .head { padding: 4px 8px 6px; color: #6b7280; font-size: 11px; }
      button { display: block; width: 100%; text-align: left; border: 0; background: none; padding: 7px 8px;
               border-radius: 6px; font: inherit; color: inherit; cursor: pointer; }
      button:hover, button:focus { background: #eef0f3; outline: none; }
      .dots { color: #6b7280; margin-left: 6px; letter-spacing: 1px; }
    </style>
    <div class="box" role="listbox"><div class="head"></div></div>`
  const box = root.querySelector('.box') as HTMLElement
  ;(root.querySelector('.head') as HTMLElement).textContent = labels.heading
  for (const login of logins) {
    const item = document.createElement('button')
    item.type = 'button'
    item.textContent = login.username || labels.noUsername
    const dots = document.createElement('span')
    dots.className = 'dots'
    dots.textContent = '••••••'
    item.append(dots)
    // mousedown, not click: keep focus in the field so blur doesn't close the list first.
    item.addEventListener('mousedown', (e) => {
      e.preventDefault()
      void fill(login.id, password, username)
    })
    box.append(item)
  }
  document.documentElement.append(host)
  list = { host, anchor }
}

function hideList(): void {
  list?.host.remove()
  list = null
}
window.addEventListener('scroll', hideList, true)
window.addEventListener('resize', hideList)

async function fill(id: string, password: HTMLInputElement, username: HTMLInputElement | null): Promise<void> {
  hideList()
  const login = (await ipcRenderer.invoke(IPC.pwTabFill, id).catch(() => null)) as {
    username: string
    password: string
  } | null
  if (!login) return
  if (username) setValue(username, login.username)
  setValue(password, login.password)
  // Filling a saved login is not a new login to offer.
  lastReported = `${login.username}\n${login.password}`
}

/** Sets a value the way typing would, so frameworks (React, Vue, ...) see the change. */
function setValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  if (setter) setter.call(input, value)
  else input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

// ---- Reporting submitted logins ----

const SUBMIT_TEXT = /로그인|로그 인|sign ?in|log ?in|계속|continue|다음|next|확인|submit|가입|sign ?up|register/i // i18n-ignore: page text pattern

/** A control that submits: a submit button, or a button-like element labelled like one. */
function submitLike(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null
  const el = target.closest<HTMLElement>('button, input[type="submit"], input[type="image"], [role="button"], a')
  if (!el) return null
  if (el instanceof HTMLInputElement) return el
  if (el instanceof HTMLButtonElement) {
    const type = (el.getAttribute('type') ?? 'submit').toLowerCase()
    if (type === 'submit' && el.form) return el
  }
  const text = (el.textContent ?? '') + ' ' + (el.getAttribute('aria-label') ?? '')
  return SUBMIT_TEXT.test(text) ? el : null
}

/** Last login reported on this page, so the same one isn't offered twice. */
let lastReported = ''

function reportFrom(origin: EventTarget | null): void {
  const scope: ParentNode =
    origin instanceof HTMLFormElement ? origin : (origin instanceof HTMLElement && origin.closest('form')) || document
  // The last filled-in password box (sign-up forms repeat it in a "confirm" box).
  const password = passwordFields(scope)
    .filter((el) => el.value)
    .pop()
  if (!password) return
  const username = usernameFor(password)?.value.trim() ?? ''
  const key = `${username}\n${password.value}`
  if (key === lastReported) return
  lastReported = key
  ipcRenderer.send(IPC.pwTabSubmitted, { username, password: password.value })
}
