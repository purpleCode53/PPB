import { useCallback, useEffect, useMemo, useState } from 'react'
import type { PasswordList } from '@shared/types'
import { errorMessage } from '../errorMessage'
import { useT } from '../i18n'

interface Props {
  onClose: () => void
}

/** Saved logins: search, reveal, copy, delete; and the sites set to "never save". */
export function PasswordManager({ onClose }: Props): React.JSX.Element {
  const t = useT()
  const api = window.browser.passwords
  const [data, setData] = useState<PasswordList | null>(null)
  const [query, setQuery] = useState('')
  const [revealed, setRevealed] = useState<Record<string, string>>({})
  const [status, setStatus] = useState<string | null>(null)

  const load = useCallback(() => void api.list().then(setData), [api])
  useEffect(() => {
    load()
    return api.onChanged(load)
  }, [api, load])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const run = async (action: () => Promise<string | null>): Promise<void> => {
    try {
      setStatus(await action())
    } catch (err) {
      setStatus(errorMessage(err) ?? t('error.unknown'))
    }
  }

  const toggleReveal = (id: string): Promise<void> =>
    run(async () => {
      if (revealed[id] !== undefined) {
        setRevealed(({ [id]: _, ...rest }) => rest)
        return null
      }
      const password = await api.reveal(id)
      if (password === null) return t('pwManager.revealCancelled')
      setRevealed((r) => ({ ...r, [id]: password }))
      return null
    })

  const copy = (id: string): Promise<void> =>
    run(async () => ((await api.copy(id)) ? t('pwManager.copied') : t('pwManager.cancelled')))

  const remove = (id: string, label: string): Promise<void> =>
    run(async () => {
      if (!window.confirm(t('pwManager.deleteQuestion', { label }))) return null
      await api.remove(id)
      return t('pwManager.deleted')
    })

  const logins = useMemo(() => {
    const q = query.trim().toLowerCase()
    const all = data?.logins ?? []
    return q ? all.filter((l) => l.origin.toLowerCase().includes(q) || l.username.toLowerCase().includes(q)) : all
  }, [data, query])

  return (
    <div className="pw-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="pw-dialog" role="dialog" aria-label={t('pwManager.title')}>
        <header>
          <span>{t('pwManager.title')}</span>
          <button className="pw-close" onClick={onClose} aria-label={t('common.close')}>
            ✕
          </button>
        </header>
        {data && !data.available && (
          <p className="pw-warning">{t('pwManager.unavailable')}</p>
        )}
        <input
          className="pw-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('pwManager.searchPlaceholder')}
          autoFocus
          spellCheck={false}
        />
        <div className="pw-list">
          {data && logins.length === 0 && (
            <p className="pw-empty">
              {data.logins.length === 0
                ? t('pwManager.empty')
                : t('pwManager.noResults')}
            </p>
          )}
          {logins.map((login) => {
            const site = login.origin.replace(/^https?:\/\//, '')
            const shown = revealed[login.id]
            return (
              <div className="pw-row" key={login.id}>
                <span className="pw-site" title={login.origin}>
                  {site}
                </span>
                <span className="pw-user">{login.username || t('passwords.noUsername')}</span>
                <span className="pw-secret">{shown ?? '••••••••'}</span>
                <button onClick={() => void toggleReveal(login.id)}>{shown !== undefined ? t('pwManager.hide') : t('pwManager.show')}</button>
                <button onClick={() => void copy(login.id)}>{t('common.copy')}</button>
                <button className="danger" onClick={() => void remove(login.id, `${site} (${login.username || t('pwManager.noName')})`)}>
                  {t('common.delete')}
                </button>
              </div>
            )
          })}
        </div>
        {!!data?.neverSave.length && (
          <section className="pw-never">
            <h3>{t('pwManager.neverSaveHeading')}</h3>
            {data.neverSave.map((origin) => (
              <div className="pw-row" key={origin}>
                <span className="pw-site">{origin.replace(/^https?:\/\//, '')}</span>
                <button onClick={() => void api.removeNeverSave(origin)}>{t('pwManager.removeFromList')}</button>
              </div>
            ))}
          </section>
        )}
        <footer>{status && <span className="pw-status">{status}</span>}</footer>
      </div>
    </div>
  )
}
