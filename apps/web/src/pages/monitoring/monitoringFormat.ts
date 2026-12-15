import type {
  MonitoringAgent,
  MonitoringRange,
  MonitoringSystem,
} from '@/api/v6/monitoring'

/** Chart colours (theme variables, so dark mode follows). */
export const COLORS = {
  failed: 'var(--red-9)',
  finished: 'var(--green-9)',
  muted: 'var(--gray-8)',
  primary: 'var(--primary-9)',
  review: 'var(--orange-9)',
}

/** Target for the slowest 5% of runs (design: Monitoring › Overview). */
export const P95_TARGET_MS = 30_000

export type Health = 'healthy' | 'watch' | 'failing' | 'idle'

/** An agent fails when 10% of its runs fail; it needs watching from 3% or when its slowest 5% pass the target. */
export function agentHealth(
  a: Pick<MonitoringAgent, 'runs' | 'failed' | 'p95Ms'>,
): Health {
  if (a.runs === 0) return 'idle'
  const rate = a.failed / a.runs
  if (rate >= 0.1) return 'failing'
  if (rate >= 0.03 || (a.p95Ms ?? 0) > P95_TARGET_MS) return 'watch'
  return 'healthy'
}

/** A connected system fails at 10% failed calls, needs watching from 2%. */
export function systemHealth(
  s: Pick<MonitoringSystem, 'calls' | 'failed'>,
): Health {
  if (s.calls === 0) return 'idle'
  const rate = s.failed / s.calls
  if (rate >= 0.1) return 'failing'
  if (rate >= 0.02) return 'watch'
  return 'healthy'
}

export const HEALTH_CLASS: Record<Health, string> = {
  failing: 'border-red-5 bg-red-2 text-red-11',
  healthy: 'border-green-5 bg-green-2 text-green-11',
  idle: 'border-gray-4 bg-gray-2 text-gray-11',
  watch: 'border-orange-5 bg-orange-2 text-orange-11',
}

/** Change against the previous period, e.g. +12% / -3%; null when there is nothing to compare. */
export function change(now: number, before: number): number | null {
  if (!before) return null
  return Math.round(((now - before) / before) * 100)
}

/** An alert value with its unit: "7", "12.5%", "42 s". */
export function formatAlertValue(metric: string, value: number): string {
  const n = Number.isInteger(value)
    ? value.toLocaleString()
    : value.toLocaleString(undefined, { maximumFractionDigits: 2 })
  if (metric === 'failure_rate' || metric === 'review_rate') return `${n}%`
  if (metric === 'slow_runs') return `${n} s`
  return n
}

export function formatCredits(n: number) {
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 })
}

/** "12%" (whole numbers), "0.4%" below 1, "-" without a base. */
export function percent(part: number, whole: number) {
  if (!whole) return '-'
  const p = (part / whole) * 100
  return p > 0 && p < 1 ? `${p.toFixed(1)}%` : `${Math.round(p)}%`
}

/** Axis label of one point: time of day for hours and 5 minutes, date for days, both for 7 days. */
export function pointLabel(at: string, range: MonitoringRange) {
  const d = new Date(at)
  if (range === '30d')
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
  const time = d.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  })
  if (range === '7d')
    return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${time}`
  return time
}

/** Metrics that can be narrowed to one agent (read from agent runs). */
export const RUN_METRICS = [
  'failed_runs',
  'failure_rate',
  'review_rate',
  'slow_runs',
  'credits',
]

export const ALERT_WINDOWS = [15, 60, 360, 1440]
