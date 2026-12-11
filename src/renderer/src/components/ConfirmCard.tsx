import { useEffect, useRef, useState } from 'react'
import type { ConfirmRequest, RiskKind } from '@shared/types'
import './ConfirmCard.css'
import type { MessageKey } from '@shared/i18n'
import { useT } from '../i18n'

const kindKey = (kind: RiskKind): MessageKey => `confirmKind.${kind}`

const AGENT: Record<string, string> = { claude: 'Claude', codex: 'Codex' }

/** Confirmations waiting for the user, newest last. Subscribed once; the panel renders the cards. */
export function useConfirmations(): [ConfirmRequest[], (id: string) => void] {
  const [requests, setRequests] = useState<ConfirmRequest[]>([])
  useEffect(() => {
    const offAsk = window.browser.ai.onConfirm((req) => setRequests((list) => [...list.filter((r) => r.id !== req.id), req]))
    const offDone = window.browser.ai.onConfirmDone((id) => setRequests((list) => list.filter((r) => r.id !== id)))
    return () => {
      offAsk()
      offDone()
    }
  }, [])
  return [requests, (id) => setRequests((list) => list.filter((r) => r.id !== id))]
}

/**
 * "The agent is about to do X on site Y": allow, refuse (with an optional reason the agent gets),
 * or stop the agent and take over the tab.
 */
export function ConfirmCard({
  request,
  onDone,
  onTakeOver
}: {
  request: ConfirmRequest
  onDone: () => void
  onTakeOver: () => void
}): React.JSX.Element {
  const t = useT()
  const [denying, setDenying] = useState(false)
  const [reason, setReason] = useState('')
  const reasonRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (denying) reasonRef.current?.focus()
  }, [denying])

  function answer(allow: boolean): void {
    void window.browser.ai.answerConfirm(
      request.id,
      allow ? { allow: true } : { allow: false, reason: reason.trim() || undefined }
    )
    onDone()
  }

  const agent = AGENT[request.agent] ?? request.agent
  return (
    <div className={`confirm-card kind-${request.kind}`} role="alertdialog" aria-label={t('confirm.label')}>
      <div className="confirm-head">
        <span className="confirm-badge">{t(kindKey(request.kind))}</span>
        <span>{t('confirm.needed', { agent })}</span>
      </div>
      <div className="confirm-title">{request.title}</div>
      <dl className="confirm-facts">
        {request.origin && (
          <>
            <dt>{t('confirm.site')}</dt>
            <dd>{request.origin}</dd>
          </>
        )}
        {request.target && request.target !== request.origin && (
          <>
            <dt>{t('confirm.target')}</dt>
            <dd className="confirm-target">{request.target}</dd>
          </>
        )}
        <dt>{t('confirm.reason')}</dt>
        <dd>{request.reason}</dd>
        {request.tool && (
          <>
            <dt>{t('confirm.tool')}</dt>
            <dd className="confirm-tool">{request.tool}</dd>
          </>
        )}
      </dl>
      {request.details?.length ? <pre className="confirm-details">{request.details.join('\n')}</pre> : null}
      {denying ? (
        <form
          className="confirm-deny"
          onSubmit={(e) => {
            e.preventDefault()
            answer(false)
          }}
        >
          <input
            ref={reasonRef}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={t('confirm.denyPlaceholder')}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setDenying(false)
            }}
          />
          <button type="submit" className="confirm-no">{t('confirm.deny')}</button>
        </form>
      ) : (
        <div className="confirm-actions">
          <button className="confirm-yes" onClick={() => answer(true)}>
            {t('confirm.allow')}
          </button>
          <button className="confirm-no" onClick={() => setDenying(true)}>
            {t('confirm.denyEllipsis')}
          </button>
          <button className="confirm-takeover" onClick={onTakeOver} title={t('confirm.takeOverTitle')}>
            {t('confirm.takeOver')}
          </button>
        </div>
      )}
    </div>
  )
}
