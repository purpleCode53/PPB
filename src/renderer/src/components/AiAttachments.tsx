import { useEffect, useMemo } from 'react'
import type { AiAttachment } from '@shared/types'
import './AiAttachments.css'
import { t, useT } from '../i18n'

/** A thumbnail from PNG bytes; the object URL lives as long as the element. */
export function AttachmentThumb({ png, alt }: { png: Uint8Array; alt: string }): React.JSX.Element {
  const url = useMemo(() => URL.createObjectURL(new Blob([new Uint8Array(png)], { type: 'image/png' })), [png])
  useEffect(() => () => URL.revokeObjectURL(url), [url])
  return <img className="attachment-thumb" src={url} alt={alt} />
}

function describe(a: AiAttachment): string {
  const size = { width: String(a.width), height: String(a.height) }
  return a.parts > 1 ? t('attachments.describeParts', { ...size, parts: a.parts }) : t('attachments.describe', size)
}

/** Captures waiting to go with the next question, above the input. */
export function AttachmentChips({
  attachments,
  onRemove,
  unsupported
}: {
  attachments: AiAttachment[]
  onRemove: (id: number) => void
  /** Set when the selected agent can't take images: shown instead of sending them silently. */
  unsupported?: string
}): React.JSX.Element | null {
  useT()
  if (!attachments.length) return null
  return (
    <div className="attachment-chips">
      {attachments.map((a) => (
        <div key={a.id} className="attachment-chip" title={describe(a)}>
          <AttachmentThumb png={a.thumbnail} alt={describe(a)} />
          <button type="button" className="attachment-x" onClick={() => onRemove(a.id)} aria-label={t('attachments.remove')}>
            ×
          </button>
        </div>
      ))}
      {unsupported && <span className="attachment-note">{unsupported}</span>}
    </div>
  )
}
