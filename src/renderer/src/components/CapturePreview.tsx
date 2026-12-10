import { useEffect, useMemo, useState } from 'react'
import type { CapturePreview as Preview } from '@shared/types'
import { errorMessage } from '../errorMessage'

interface Props {
  preview: Preview
  onClose: () => void
  /** Hands the capture to the AI panel and closes the preview. Absent when the AI can't take images. */
  onAskAi?: (id: number) => Promise<void>
}

type Status = { kind: 'saved'; path: string } | { kind: 'copied' } | { kind: 'error'; message: string } | null

/** Shows a fresh capture; nothing is saved or copied until the user picks an action. */
export function CapturePreview({ preview, onClose, onAskAi }: Props): React.JSX.Element {
  const api = window.browser.capture
  const [status, setStatus] = useState<Status>(null)
  const [busy, setBusy] = useState(false)

  const url = useMemo(
    () => URL.createObjectURL(new Blob([new Uint8Array(preview.png)], { type: 'image/png' })),
    [preview]
  )
  useEffect(() => () => URL.revokeObjectURL(url), [url])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const run = async (action: () => Promise<Status>): Promise<void> => {
    setBusy(true)
    try {
      setStatus(await action())
    } catch (err) {
      setStatus({ kind: 'error', message: errorMessage(err) ?? '알 수 없는 오류가 발생했습니다.' })
    } finally {
      setBusy(false)
    }
  }

  const save = (): Promise<void> =>
    run(async () => {
      const path = await api.save(preview.id)
      return path ? { kind: 'saved', path } : status
    })
  const copy = (): Promise<void> =>
    run(async () => {
      await api.copy(preview.id)
      return { kind: 'copied' }
    })

  return (
    <div className="capture-overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="capture-dialog" role="dialog" aria-label="캡처 미리보기">
        <header>
          <span>캡처 미리보기</span>
          <span className="capture-size">
            {preview.width}×{preview.height}
          </span>
          <button className="capture-close" onClick={onClose} aria-label="닫기">
            ✕
          </button>
        </header>
        <div className="capture-image">
          <img src={url} alt="캡처한 페이지" />
        </div>
        <footer>
          <span className={`capture-message${status?.kind === 'error' ? ' error' : ''}`}>
            {status?.kind === 'saved' && (
              <>
                저장됨 ·{' '}
                <button className="link" onClick={() => void api.reveal(status.path)} title={status.path}>
                  폴더에서 보기
                </button>
              </>
            )}
            {status?.kind === 'copied' && '클립보드에 복사됨'}
            {status?.kind === 'error' && `실패: ${status.message}`}
          </span>
          <button onClick={onClose}>닫기</button>
          {onAskAi && (
            <button
              disabled={busy}
              onClick={() => void run(async () => (await onAskAi(preview.id), null))}
              title="이 캡처를 AI 패널에 첨부하고 질문합니다"
            >
              AI에게 묻기
            </button>
          )}
          <button disabled={busy} onClick={() => void copy()}>
            클립보드 복사
          </button>
          <button className="primary" disabled={busy} onClick={() => void save()}>
            저장…
          </button>
        </footer>
      </div>
    </div>
  )
}
