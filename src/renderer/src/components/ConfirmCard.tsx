import { useEffect, useRef, useState } from 'react'
import type { ConfirmRequest, RiskKind } from '@shared/types'
import './ConfirmCard.css'

const KIND: Record<RiskKind, string> = {
  payment: '결제·구매',
  send: '메시지·글 전송',
  login: '로그인',
  password: '비밀번호 입력',
  submit: '폼 제출',
  delete: '삭제·해지',
  upload: '파일 업로드',
  download: '파일 다운로드',
  dialog: '확인 대화상자',
  frame: '다른 사이트 프레임',
  script: '스크립트 실행',
  navigate: '새 사이트로 이동'
}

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
    <div className={`confirm-card kind-${request.kind}`} role="alertdialog" aria-label="에이전트 동작 확인">
      <div className="confirm-head">
        <span className="confirm-badge">{KIND[request.kind]}</span>
        <span>{agent}가 진행하기 전에 확인이 필요합니다</span>
      </div>
      <div className="confirm-title">{request.title}</div>
      <dl className="confirm-facts">
        {request.origin && (
          <>
            <dt>사이트</dt>
            <dd>{request.origin}</dd>
          </>
        )}
        {request.target && request.target !== request.origin && (
          <>
            <dt>보내는 곳</dt>
            <dd className="confirm-target">{request.target}</dd>
          </>
        )}
        <dt>판단 근거</dt>
        <dd>{request.reason}</dd>
        {request.tool && (
          <>
            <dt>도구</dt>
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
            placeholder="거부 사유 (선택, 에이전트에게 전달)"
            onKeyDown={(e) => {
              if (e.key === 'Escape') setDenying(false)
            }}
          />
          <button type="submit" className="confirm-no">거부</button>
        </form>
      ) : (
        <div className="confirm-actions">
          <button className="confirm-yes" onClick={() => answer(true)}>
            허용
          </button>
          <button className="confirm-no" onClick={() => setDenying(true)}>
            거부…
          </button>
          <button className="confirm-takeover" onClick={onTakeOver} title="에이전트를 바로 멈추고 이 탭을 직접 조작합니다">
            멈추고 직접 하기
          </button>
        </div>
      )}
    </div>
  )
}
