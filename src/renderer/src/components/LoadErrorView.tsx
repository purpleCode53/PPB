import type { LoadError } from '@shared/types'

/** Plain-language headline for the common Chromium net errors; anything else gets a generic one. */
function headline(code: number): string {
  switch (code) {
    case -105: // ERR_NAME_NOT_RESOLVED
    case -137: // ERR_NAME_RESOLUTION_FAILED
      return '주소를 찾을 수 없습니다'
    case -106: // ERR_INTERNET_DISCONNECTED
      return '인터넷에 연결되어 있지 않습니다'
    case -102: // ERR_CONNECTION_REFUSED
      return '사이트에서 연결을 거부했습니다'
    case -7: // ERR_TIMED_OUT
    case -118: // ERR_CONNECTION_TIMED_OUT
      return '사이트 응답 시간이 초과되었습니다'
    case -101: // ERR_CONNECTION_RESET
    case -100: // ERR_CONNECTION_CLOSED
      return '연결이 끊어졌습니다'
    case -109: // ERR_ADDRESS_UNREACHABLE
      return '사이트에 연결할 수 없습니다'
    default:
      // -200..-299 are certificate errors.
      if (code <= -200 && code > -300) return '안전한 연결을 만들 수 없습니다'
      return '페이지를 열 수 없습니다'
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
          {error.description || '알 수 없는 오류'} ({error.code})
        </p>
        <button className="load-error-retry" onClick={onRetry}>
          다시 시도
        </button>
      </div>
    </div>
  )
}
