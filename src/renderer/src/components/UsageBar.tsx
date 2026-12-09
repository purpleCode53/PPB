import type { AiUsage } from '@shared/types'

/** 950 → `950`, 12_345 → `12.3k`, 1_000_000 → `1M`. */
export function formatTokens(n: number): string {
  if (n < 1000) return String(Math.round(n))
  if (n < 1_000_000) return `${trim(n / 1000)}k`
  return `${trim(n / 1_000_000)}M`
}

function trim(x: number): string {
  return (x < 10 ? x.toFixed(1) : x.toFixed(0)).replace(/\.0$/, '')
}

function level(percent: number): string {
  return percent >= 90 ? ' danger' : percent >= 70 ? ' warn' : ''
}

function resetText(resetsAt?: number): string {
  if (!resetsAt) return ''
  const d = new Date(resetsAt * 1000)
  const sameDay = d.toDateString() === new Date().toDateString()
  const time = d.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' })
  return sameDay ? `${time} 초기화` : `${d.getMonth() + 1}월 ${d.getDate()}일 ${time} 초기화`
}

/** One line under the AI input: context fill, conversation tokens and plan limits (like Orca's bar). */
export function UsageBar({ usage }: { usage?: AiUsage }): React.JSX.Element | null {
  if (!usage) return null
  const { contextTokens, contextWindow, inputTokens, outputTokens, costUsd, limits } = usage
  const hasContext = contextTokens !== undefined
  if (!hasContext && !limits?.length) return null

  const percent = hasContext && contextWindow ? Math.min(100, (contextTokens / contextWindow) * 100) : null
  const details = [
    hasContext &&
      `컨텍스트: ${contextTokens.toLocaleString()}${contextWindow ? ` / ${contextWindow.toLocaleString()} 토큰` : ' 토큰'}`,
    inputTokens !== undefined && `이 대화 입력: ${inputTokens.toLocaleString()} 토큰 (캐시 포함)`,
    outputTokens !== undefined && `이 대화 출력: ${outputTokens.toLocaleString()} 토큰`,
    costUsd !== undefined && `API 정가 환산: $${costUsd.toFixed(4)} (구독 요금과 다를 수 있음)`
  ]
    .filter(Boolean)
    .join('\n')

  return (
    <div className="usage-bar">
      {hasContext && (
        <div className="usage-context" title={details}>
          {percent !== null && (
            <span className={`usage-meter${level(percent)}`} aria-hidden="true">
              <span style={{ width: `${Math.max(percent, 2)}%` }} />
            </span>
          )}
          <span>
            {formatTokens(contextTokens)}
            {contextWindow ? ` / ${formatTokens(contextWindow)}` : ''}
          </span>
          {inputTokens !== undefined && outputTokens !== undefined && (
            <span className="usage-io">
              ↑{formatTokens(inputTokens)} ↓{formatTokens(outputTokens)}
            </span>
          )}
        </div>
      )}
      {!!limits?.length && (
        <div className="usage-limits">
          {limits.map((l) => (
            <span
              key={l.id}
              className={`usage-limit${level(l.usedPercent)}`}
              title={`${l.label} 사용 한도 ${l.usedPercent}% 사용${l.resetsAt ? ` · ${resetText(l.resetsAt)}` : ''}`}
            >
              {l.label} {l.usedPercent}%
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
