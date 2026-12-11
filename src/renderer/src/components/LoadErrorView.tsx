import type { LoadError } from '@shared/types'
import { t, useT } from '../i18n'

/** Plain-language headline for the common Chromium net errors; anything else gets a generic one. */
function headline(code: number): string {
  switch (code) {
    case -105: // ERR_NAME_NOT_RESOLVED
    case -137: // ERR_NAME_RESOLUTION_FAILED
      return t('loadError.nameNotResolved')
    case -106: // ERR_INTERNET_DISCONNECTED
      return t('loadError.offline')
    case -102: // ERR_CONNECTION_REFUSED
      return t('loadError.refused')
    case -7: // ERR_TIMED_OUT
    case -118: // ERR_CONNECTION_TIMED_OUT
      return t('loadError.timedOut')
    case -101: // ERR_CONNECTION_RESET
    case -100: // ERR_CONNECTION_CLOSED
      return t('loadError.reset')
    case -109: // ERR_ADDRESS_UNREACHABLE
      return t('loadError.unreachable')
    default:
      // -200..-299 are certificate errors.
      if (code <= -200 && code > -300) return t('loadError.certificate')
      return t('loadError.generic')
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).host || url
  } catch {
    return url
  }
}

/** Shown in the content area (with the native page view hidden) when the main frame failed to load. */
export function LoadErrorView({
  error,
  onRetry
}: {
  error: LoadError
  onRetry: () => void
}): React.JSX.Element {
  useT()
  return (
    <div className="load-error" role="alert">
      <div className="load-error-body">
        <svg className="load-error-icon" viewBox="0 0 24 24" aria-hidden="true">
          <circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <path d="M12 7.5v5.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          <circle cx="12" cy="16.3" r="1.1" fill="currentColor" />
        </svg>
        <h1>{headline(error.code)}</h1>
        <p className="load-error-url">{hostOf(error.url)}</p>
        <p className="load-error-code">
          {error.description || t('loadError.unknown')} ({error.code})
        </p>
        <button className="load-error-retry" onClick={onRetry}>
          {t('common.retry')}
        </button>
      </div>
    </div>
  )
}
