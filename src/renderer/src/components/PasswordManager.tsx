import { useCallback, useEffect, useMemo, useState } from 'react'
import type { PasswordList } from '@shared/types'
import { errorMessage } from '../errorMessage'

interface Props {
  onClose: () => void
}

/** Saved logins: search, reveal, copy, delete; and the sites set to "never save". */
export function PasswordManager({ onClose }: Props): React.JSX.Element {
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
      setStatus(errorMessage(err) ?? '알 수 없는 오류가 발생했습니다.')
    }
  }

  const toggleReveal = (id: string): Promise<void> =>
    run(async () => {
      if (revealed[id] !== undefined) {
        setRevealed(({ [id]: _, ...rest }) => rest)
        return null
      }
      const password = await api.reveal(id)
      if (password === null) return '확인이 취소되어 비밀번호를 표시하지 않았습니다.'
      setRevealed((r) => ({ ...r, [id]: password }))
      return null
    })

  const copy = (id: string): Promise<void> =>
    run(async () => ((await api.copy(id)) ? '비밀번호를 클립보드에 복사했습니다.' : '확인이 취소되었습니다.'))

  const remove = (id: string, label: string): Promise<void> =>
    run(async () => {
      if (!window.confirm(`${label} 비밀번호를 삭제할까요?`)) return null
      await api.remove(id)
      return '삭제했습니다.'
    })

  const logins = useMemo(() => {
    const q = query.trim().toLowerCase()
    const all = data?.logins ?? []
    return q ? all.filter((l) => l.origin.toLowerCase().includes(q) || l.username.toLowerCase().includes(q)) : all
  }, [data, query])

  return (
    <div className="pw-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="pw-dialog" role="dialog" aria-label="비밀번호 관리자">
        <header>
          <span>비밀번호 관리자</span>
          <button className="pw-close" onClick={onClose} aria-label="닫기">
            ✕
          </button>
        </header>
        {data && !data.available && (
          <p className="pw-warning">이 기기에서는 OS 키체인 암호화를 쓸 수 없어 비밀번호를 저장하지 않습니다.</p>
        )}
        <input
          className="pw-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="사이트 또는 사용자 이름 검색"
          autoFocus
          spellCheck={false}
        />
        <div className="pw-list">
          {data && logins.length === 0 && (
            <p className="pw-empty">
              {data.logins.length === 0
                ? '저장된 비밀번호가 없습니다. 사이트에 로그인하면 저장할지 물어봅니다.'
                : '검색 결과가 없습니다.'}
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
                <span className="pw-user">{login.username || '(사용자 이름 없음)'}</span>
                <span className="pw-secret">{shown ?? '••••••••'}</span>
                <button onClick={() => void toggleReveal(login.id)}>{shown !== undefined ? '숨기기' : '보기'}</button>
                <button onClick={() => void copy(login.id)}>복사</button>
                <button className="danger" onClick={() => void remove(login.id, `${site} (${login.username || '이름 없음'})`)}>
                  삭제
                </button>
              </div>
            )
          })}
        </div>
        {!!data?.neverSave.length && (
          <section className="pw-never">
            <h3>저장 안 함으로 설정한 사이트</h3>
            {data.neverSave.map((origin) => (
              <div className="pw-row" key={origin}>
                <span className="pw-site">{origin.replace(/^https?:\/\//, '')}</span>
                <button onClick={() => void api.removeNeverSave(origin)}>목록에서 제거</button>
              </div>
            ))}
          </section>
        )}
        <footer>{status && <span className="pw-status">{status}</span>}</footer>
      </div>
    </div>
  )
}
