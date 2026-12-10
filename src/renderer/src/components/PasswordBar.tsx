import { useState } from 'react'
import type { PasswordOffer, PasswordOfferAnswer } from '@shared/types'
import { errorMessage } from '../errorMessage'

interface Props {
  offer: PasswordOffer
  onDone: () => void
}

/** "Save password?" row under the toolbar, after a login is submitted (like Chrome's key bubble). */
export function PasswordBar({ offer, onDone }: Props): React.JSX.Element {
  const [error, setError] = useState<string | null>(null)
  const site = offer.origin.replace(/^https?:\/\//, '')

  const answer = async (choice: PasswordOfferAnswer): Promise<void> => {
    try {
      await window.browser.passwords.answerOffer(offer.id, choice)
      onDone()
    } catch (err) {
      setError(errorMessage(err) ?? '저장하지 못했습니다.')
    }
  }

  return (
    <div className="password-bar" role="dialog" aria-label="비밀번호 저장">
      <span className="password-bar-key" aria-hidden="true">
        🔑
      </span>
      <span className="password-bar-text">
        {offer.update ? '비밀번호를 업데이트할까요?' : '비밀번호를 저장할까요?'}
        <span className="password-bar-detail">
          {site}
          {offer.username ? ` · ${offer.username}` : ''}
        </span>
      </span>
      {error && <span className="password-bar-error">{error}</span>}
      {!offer.update && (
        <button onClick={() => void answer('never')} title="이 사이트에서는 다시 묻지 않습니다">
          이 사이트는 안 함
        </button>
      )}
      <button onClick={() => void answer('dismiss')}>닫기</button>
      <button className="primary" onClick={() => void answer('save')}>
        {offer.update ? '업데이트' : '저장'}
      </button>
    </div>
  )
}
