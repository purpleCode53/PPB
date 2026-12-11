import { useState } from 'react'
import type { PasswordOffer, PasswordOfferAnswer } from '@shared/types'
import { errorMessage } from '../errorMessage'
import { useT } from '../i18n'

interface Props {
  offer: PasswordOffer
  onDone: () => void
}

/** "Save password?" row under the toolbar, after a login is submitted (like Chrome's key bubble). */
export function PasswordBar({ offer, onDone }: Props): React.JSX.Element {
  const t = useT()
  const [error, setError] = useState<string | null>(null)
  const site = offer.origin.replace(/^https?:\/\//, '')

  const answer = async (choice: PasswordOfferAnswer): Promise<void> => {
    try {
      await window.browser.passwords.answerOffer(offer.id, choice)
      onDone()
    } catch (err) {
      setError(errorMessage(err) ?? t('passwordBar.saveFailed'))
    }
  }

  return (
    <div className="password-bar" role="dialog" aria-label={t('passwordBar.label')}>
      <span className="password-bar-key" aria-hidden="true">
        🔑
      </span>
      <span className="password-bar-text">
        {offer.update ? t('passwordBar.updateQuestion') : t('passwordBar.saveQuestion')}
        <span className="password-bar-detail">
          {site}
          {offer.username ? ` · ${offer.username}` : ''}
        </span>
      </span>
      {error && <span className="password-bar-error">{error}</span>}
      {!offer.update && (
        <button onClick={() => void answer('never')} title={t('passwordBar.neverTitle')}>
          {t('passwordBar.never')}
        </button>
      )}
      <button onClick={() => void answer('dismiss')}>{t('common.close')}</button>
      <button className="primary" onClick={() => void answer('save')}>
        {offer.update ? t('passwordBar.update') : t('common.save')}
      </button>
    </div>
  )
}
