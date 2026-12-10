import { useEffect, useMemo } from 'react'
import type { AiAttachment } from '@shared/types'
import './AiAttachments.css'

/** A thumbnail from PNG bytes; the object URL lives as long as the element. */
export function AttachmentThumb({ png, alt }: { png: Uint8Array; alt: string }): React.JSX.Element {
  const url = useMemo(() => URL.createObjectURL(new Blob([new Uint8Array(png)], { type: 'image/png' })), [png])
  useEffect(() => () => URL.revokeObjectURL(url), [url])
  return <img className="attachment-thumb" src={url} alt={alt} />
}

function describe(a: AiAttachment): string {
  return `캡처 ${a.width}×${a.height}${a.parts > 1 ? ` · ${a.parts}장으로 나눠 보냄` : ''}`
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
  if (!attachments.length) return null
  return (
    <div className="attachment-chips">
      {attachments.map((a) => (
        <div key={a.id} className="attachment-chip" title={describe(a)}>
          <AttachmentThumb png={a.thumbnail} alt={describe(a)} />
          <button type="button" className="attachment-x" onClick={() => onRemove(a.id)} aria-label="첨부 빼기">
            ×
          </button>
        </div>
      ))}
      {unsupported && <span className="attachment-note">{unsupported}</span>}
    </div>
  )
}
