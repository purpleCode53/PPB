import { useState } from 'react'

/** Generic page icon, used when a site has no favicon or it fails to load. */
function DefaultIcon(): React.JSX.Element {
  return (
    <svg className="tab-icon tab-icon-default" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" strokeWidth="1.2" />
      <path
        d="M1.75 8h12.5M8 1.75c1.8 1.7 2.7 3.8 2.7 6.25S9.8 12.55 8 14.25M8 1.75C6.2 3.45 5.3 5.55 5.3 8s.9 4.55 2.7 6.25"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
      />
    </svg>
  )
}

/** A site icon that swaps itself for `fallback` when the image fails to load (404, `data:,`, ...). */
export function Favicon({
  src,
  className,
  fallback
}: {
  src: string
  className?: string
  fallback: React.ReactNode
}): React.JSX.Element {
  const [failed, setFailed] = useState(false)
  if (failed) return <>{fallback}</>
  return <img className={className} src={src} alt="" onError={() => setFailed(true)} />
}

export function TabIcon({ favicon, loading }: { favicon?: string; loading: boolean }): React.JSX.Element {
  if (loading) return <span className="tab-icon spinner" />
  // Keyed by URL so a new favicon gets a fresh try after an earlier one failed.
  return favicon ? (
    <Favicon key={favicon} src={favicon} className="tab-icon" fallback={<DefaultIcon />} />
  ) : (
    <DefaultIcon />
  )
}
