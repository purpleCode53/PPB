import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import {
  app,
  BrowserWindow,
  clipboard,
  safeStorage,
  systemPreferences
} from 'electron'
import {
  IPC,
  type PasswordList,
  type PasswordOffer,
  type PasswordOfferAnswer,
  type SavedLogin
} from '@shared/types'
import { isIncognito } from './incognito'
import { handle, handleFromTab, onFromTab } from './security'
import { t } from './i18n'

/**
 * Password manager: saves logins submitted in tabs and offers them back on the same site.
 *
 * - Passwords are encrypted with `safeStorage` (the OS keychain) and written to
 *   `<userData>/passwords.json`. Without keychain encryption nothing is saved.
 * - The tab preload (src/preload/tab.ts) reports submitted logins and asks for saved ones. The site
 *   is always the sending frame's origin (checked in security.ts `handleFromTab`/`onFromTab`), never
 *   something the page sends, and a login is only handed to a page of its own origin, and only
 *   after the user picks it.
 * - The UI never receives a password except through reveal/copy, which ask the OS to confirm the
 *   user first (Touch ID where the Mac has it).
 */

interface StoredLogin extends SavedLogin {
  /** base64 of `safeStorage.encryptString(password)`. */
  secret: string
}

interface StoreFile {
  version: 1
  logins: StoredLogin[]
  neverSave: string[]
}

/** Submitted logins waiting for the user's "save?" answer, by offer id. */
interface PendingOffer extends PasswordOffer {
  password: string
  /** The login being updated (same site and username), if any. */
  existingId?: string
}

const MAX_USERNAME = 500
const MAX_PASSWORD = 1000
/** Unanswered offers are dropped after this long, so passwords don't linger in memory. */
const OFFER_TTL_MS = 10 * 60 * 1000

function storePath(): string {
  return join(app.getPath('userData'), 'passwords.json')
}

class PasswordStore {
  private data: StoreFile = { version: 1, logins: [], neverSave: [] }

  constructor() {
    try {
      if (existsSync(storePath())) {
        const file = JSON.parse(readFileSync(storePath(), 'utf8')) as Partial<StoreFile>
        this.data = {
          version: 1,
          logins: Array.isArray(file.logins) ? file.logins : [],
          neverSave: Array.isArray(file.neverSave) ? file.neverSave : []
        }
      }
    } catch (err) {
      console.error('[passwords] could not read the store:', err)
    }
  }

  get available(): boolean {
    return safeStorage.isEncryptionAvailable()
  }

  list(): PasswordList {
    return {
      logins: this.data.logins
        .map(({ secret: _secret, ...login }) => login)
        .sort((a, b) => a.origin.localeCompare(b.origin) || a.username.localeCompare(b.username)),
      neverSave: [...this.data.neverSave].sort(),
      available: this.available
    }
  }

  forOrigin(origin: string): StoredLogin[] {
    return this.data.logins.filter((l) => l.origin === origin)
  }

  get(id: string): StoredLogin | undefined {
    return this.data.logins.find((l) => l.id === id)
  }

  password(login: StoredLogin): string {
    return safeStorage.decryptString(Buffer.from(login.secret, 'base64'))
  }

  isNeverSave(origin: string): boolean {
    return this.data.neverSave.includes(origin)
  }

  /** Saves a new login, or replaces the password of `existingId`. */
  save(origin: string, username: string, password: string, existingId?: string): void {
    if (!this.available) throw new Error(t('passwords.cannotEncrypt'))
    const secret = safeStorage.encryptString(password).toString('base64')
    const existing = existingId ? this.get(existingId) : undefined
    if (existing) existing.secret = secret
    else {
      this.data.logins.push({ id: randomUUID(), origin, username, secret, createdAt: Date.now(), lastUsedAt: 0 })
    }
    this.write()
  }

  touch(login: StoredLogin): void {
    login.lastUsedAt = Date.now()
    this.write()
  }

  remove(id: string): void {
    this.data.logins = this.data.logins.filter((l) => l.id !== id)
    this.write()
  }

  addNeverSave(origin: string): void {
    if (!this.data.neverSave.includes(origin)) this.data.neverSave.push(origin)
    this.write()
  }

  removeNeverSave(origin: string): void {
    this.data.neverSave = this.data.neverSave.filter((o) => o !== origin)
    this.write()
  }

  private write(): void {
    const file = storePath()
    mkdirSync(dirname(file), { recursive: true })
    // Write then rename, so a crash never leaves a half-written store.
    const tmp = `${file}.tmp`
    writeFileSync(tmp, JSON.stringify(this.data, null, 2), { mode: 0o600 })
    renameSync(tmp, file)
  }
}

/** True while saved logins must not reach pages (an AI agent is driving the tabs). */
let autofillBlocked: () => boolean = () => false

/**
 * Saved logins are not listed or filled in pages while this returns true. An agent's clicks are
 * real input events, so the page can't tell them from the user's; the only safe rule is "not while
 * an agent is at work". The user stops the agent (■ or 멈추기) to fill a password themselves.
 */
export function setPasswordAutofillBlocked(blocked: () => boolean): void {
  autofillBlocked = blocked
}

/** Wires the password IPC for tabs (tab preload) and for the UI. Call once, after app ready. */
export function registerPasswordIpc(): void {
  const store = new PasswordStore()
  const offers = new Map<string, PendingOffer>()

  const uiWindow = (): BrowserWindow | undefined => BrowserWindow.getAllWindows().find((w) => !isIncognito(w.webContents))
  const notifyChanged = (): void => uiWindow()?.webContents.send(IPC.pwChanged)

  // ---- From tab pages (src/preload/tab.ts) ----

  /** Saved usernames for the page's site, to list under its login fields. No passwords. */
  handleFromTab(IPC.pwTabQuery, (sender) => {
    // The list's labels come along: the tab preload has no language of its own.
    const labels = { heading: t('passwords.savedInPpb'), noUsername: t('passwords.noUsername') }
    if (isIncognito(sender.contents) || !store.available || autofillBlocked()) return { logins: [], labels }
    return { logins: store.forOrigin(sender.origin).map((l) => ({ id: l.id, username: l.username })), labels }
  })

  /** The login the user just picked in the page's list. Only for its own site. */
  handleFromTab(IPC.pwTabFill, (sender, id) => {
    const login = typeof id === 'string' ? store.get(id) : undefined
    if (isIncognito(sender.contents) || !login || login.origin !== sender.origin || autofillBlocked()) return null
    try {
      const password = store.password(login)
      store.touch(login)
      return { username: login.username, password }
    } catch (err) {
      console.error('[passwords] decrypt failed:', err)
      return null
    }
  })

  onFromTab(IPC.pwTabSubmitted, (sender, login) => {
    if (isIncognito(sender.contents) || !store.available || store.isNeverSave(sender.origin)) return
    const { username, password } = (login ?? {}) as { username?: unknown; password?: unknown }
    if (typeof username !== 'string' || typeof password !== 'string') return
    if (!password || password.length > MAX_PASSWORD || username.length > MAX_USERNAME) return

    const existing = store.forOrigin(sender.origin).find((l) => l.username === username)
    try {
      if (existing && store.password(existing) === password) return // already saved
    } catch {
      // Undecryptable entry (keychain changed): offer to overwrite it.
    }
    // One offer per tab: a newer submit replaces an unanswered one.
    for (const [id, offer] of offers) if (offer.tabId === sender.tabId) offers.delete(id)

    const offer: PendingOffer = {
      id: randomUUID(),
      tabId: sender.tabId,
      origin: sender.origin,
      username,
      update: !!existing,
      password,
      existingId: existing?.id
    }
    offers.set(offer.id, offer)
    setTimeout(() => offers.delete(offer.id), OFFER_TTL_MS).unref()
    const { password: _p, existingId: _e, ...visible } = offer
    uiWindow()?.webContents.send(IPC.pwOffer, visible satisfies PasswordOffer)
  })

  // ---- From the UI ----

  handle(IPC.pwList, (e) => isIncognito(e.sender) ? { logins: [], neverSave: [], available: false } : store.list())

  handle(IPC.pwAnswerOffer, (e, id: string, answer: PasswordOfferAnswer) => {
    if (isIncognito(e.sender)) return
    const offer = offers.get(id)
    offers.delete(id)
    if (!offer) return
    if (answer === 'save') store.save(offer.origin, offer.username, offer.password, offer.existingId)
    else if (answer === 'never') store.addNeverSave(offer.origin)
    else return
    notifyChanged()
  })

  /** Reveal and copy hand the password out of the app, so the OS confirms it's the user first. */
  const confirmUser = async (reason: string): Promise<boolean> => {
    if (process.platform !== 'darwin' || !systemPreferences.canPromptTouchID()) return true
    try {
      await systemPreferences.promptTouchID(reason)
      return true
    } catch {
      return false
    }
  }

  handle(IPC.pwReveal, async (e, id: string) => {
    if (isIncognito(e.sender)) return null
    const login = store.get(id)
    if (!login || !(await confirmUser(t('passwords.touchIdReveal')))) return null
    return store.password(login)
  })

  handle(IPC.pwCopy, async (e, id: string) => {
    if (isIncognito(e.sender)) return false
    const login = store.get(id)
    if (!login || !(await confirmUser(t('passwords.touchIdCopy')))) return false
    clipboard.writeText(store.password(login))
    return true
  })

  handle(IPC.pwRemove, (e, id: string) => {
    if (isIncognito(e.sender)) return
    store.remove(id)
    notifyChanged()
  })

  handle(IPC.pwRemoveNeverSave, (e, origin: string) => {
    if (isIncognito(e.sender)) return
    store.removeNeverSave(origin)
    notifyChanged()
  })
}
