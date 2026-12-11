import { useEffect, useMemo, useState } from 'react'
import type { CapturePreview as Preview } from '@shared/types'
import { errorMessage } from '../errorMessage'
import { useT } from '../i18n'

interface Props {
  preview: Preview
  onClose: () => void
  /** Hands the capture to the AI panel and closes the preview. Absent when the AI can't take images. */
  onAskAi?: (id: number) => Promise<void>
}

type Status = { kind: 'saved'; path: string } | { kind: 'copied' } | { kind: 'error'; message: string } | null

/** Shows a fresh capture; nothing is saved or copied until the user picks an action. */
export function CapturePreview({ preview, onClose, onAskAi }: Props): React.JSX.Element {
  const t = useT()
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
      setStatus({ kind: 'error', message: errorMessage(err) ?? t('error.unknown') })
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
      <div className="capture-dialog" role="dialog" aria-label={t('capturePreview.title')}>
        <header>
          <span>{t('capturePreview.title')}</span>
          <span className="capture-size">
            {preview.width}×{preview.height}
          </span>
          <button className="capture-close" onClick={onClose} aria-label={t('common.close')}>
            ✕
          </button>
        </header>
        <div className="capture-image">
          <img src={url} alt={t('capturePreview.imageAlt')} />
        </div>
        <footer>
          <span className={`capture-message${status?.kind === 'error' ? ' error' : ''}`}>
            {status?.kind === 'saved' && (
              <>
                {t('capturePreview.saved')} ·{' '}
                <button className="link" onClick={() => void api.reveal(status.path)} title={status.path}>
                  {t('capturePreview.showInFolder')}
                </button>
              </>
            )}
            {status?.kind === 'copied' && t('capturePreview.copied')}
            {status?.kind === 'error' && t('capturePreview.failed', { message: status.message })}
          </span>
          <button onClick={onClose}>{t('common.close')}</button>
          {onAskAi && (
            <button
              disabled={busy}
              onClick={() => void run(async () => (await onAskAi(preview.id), null))}
              title={t('capturePreview.askAiTitle')}
            >
              {t('capturePreview.askAi')}
            </button>
          )}
          <button disabled={busy} onClick={() => void copy()}>
            {t('capturePreview.copy')}
          </button>
          <button className="primary" disabled={busy} onClick={() => void save()}>
            {t('capturePreview.save')}
          </button>
        </footer>
      </div>
    </div>
  )
}
