import type { AiUsage, AiUsageLimit } from '@shared/types'
import { getLanguage, t, useT } from '../i18n'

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
  const time = d.toLocaleTimeString(getLanguage(), { hour: 'numeric', minute: '2-digit' })
  if (sameDay) return t('usage.resetAt', { time })
  const date = d.toLocaleDateString(getLanguage(), { month: 'short', day: 'numeric' })
  return t('usage.resetOn', { date, time })
}

/** A plan window by its length: 300 min → `5시간` / `5h`, 10080 min → `주간` / `Weekly`. */
function limitLabel(limit: AiUsageLimit): string {
  const minutes = limit.windowMinutes
  if (!minutes) return limit.label
  if (minutes === 10080) return t('usage.weekly')
  if (minutes % 1440 === 0) return t('usage.days', { n: minutes / 1440 })
  if (minutes % 60 === 0) return t('usage.hours', { n: minutes / 60 })
  return t('usage.minutes', { n: minutes })
}

/** One line under the AI input: context fill, conversation tokens and plan limits (like Orca's bar). */
export function UsageBar({ usage }: { usage?: AiUsage }): React.JSX.Element | null {
  const t = useT()
  if (!usage) return null
  const { contextTokens, contextWindow, inputTokens, outputTokens, costUsd, limits } = usage
  const hasContext = contextTokens !== undefined
  if (!hasContext && !limits?.length) return null

  const percent = hasContext && contextWindow ? Math.min(100, (contextTokens / contextWindow) * 100) : null
  const details = [
    hasContext &&
      (contextWindow
        ? t('usage.contextOf', { used: contextTokens, window: contextWindow })
        : t('usage.context', { used: contextTokens })),
    inputTokens !== undefined && t('usage.input', { count: inputTokens }),
    outputTokens !== undefined && t('usage.output', { count: outputTokens }),
    costUsd !== undefined && t('usage.cost', { cost: costUsd.toFixed(4) })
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
              title={`${t('usage.limitTitle', { label: limitLabel(l), percent: l.usedPercent })}${l.resetsAt ? ` · ${resetText(l.resetsAt)}` : ''}`}
            >
              {limitLabel(l)} {l.usedPercent}%
            </span>
          ))}
        </div>
      )}
    </div>
  )
}
