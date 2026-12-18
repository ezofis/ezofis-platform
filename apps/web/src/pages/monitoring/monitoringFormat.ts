import type {
  MonitoringAgent,
  MonitoringRange,
  MonitoringSystem,
} from '@/api/v6/monitoring'

/** Chart colours (theme variables, so dark mode follows). Design: Finished green, Sent for review purple, Failed red. */
export const COLORS = {
  failed: 'var(--red-9)',
  finished: 'var(--green-9)',
  muted: 'var(--gray-8)',
  primary: 'var(--primary-9)',
  review: 'var(--primary-9)',
}

/** One colour per line (agents, sign-ins), in the design's order. */
export const SERIES_COLORS = [
  'var(--primary-9)',
  'var(--cyan-9)',
  'var(--orange-9)',
  'var(--pink-9)',
  'var(--green-9)',
  'var(--yellow-9)',
]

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

/** Status pills as in the design: soft background, no border. */
export const HEALTH_CLASS: Record<Health, string> = {
  failing: 'bg-red-3 text-red-11',
  healthy: 'bg-green-3 text-green-11',
  idle: 'bg-gray-3 text-gray-11',
  watch: 'bg-yellow-3 text-yellow-11',
}

/**
 * A failure cause as people read it: error codes such as "SAP_TIMEOUT" become "SAP timeout" (a short first word
 * stays in capitals); plain-language reasons are kept as they are.
 */
export function causeLabel(cause: string) {
  if (!/^[A-Z0-9_]+$/.test(cause)) return cause
  const words = cause.split('_').filter(Boolean)
  return words
    .map((w, i) =>
      i === 0
        ? w.length <= 4
          ? w
          : w[0] + w.slice(1).toLowerCase()
        : w.toLowerCase(),
    )
    .join(' ')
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

/** Space between two names at the end of the lines, in pixels. */
const LABEL_GAP = 13

/**
 * Which lines get their name at the end, and how far to move each name down so none sit on top of another.
 * Lines that end at 0 get no name (they lie on the axis, and the legend above names them). The others are
 * placed from the top down, each at least LABEL_GAP below the one before, using the chart's own scale
 * (0 to a rounded-up maximum, like the axis).
 */
export function endLabelShifts(
  data: Array<{ at: string }>,
  series: Array<{ key: string }>,
  height: number,
): Record<string, number> {
  if (data.length === 0) return {}
  const value = (d: { at: string }, key: string) =>
    Number((d as Record<string, unknown>)[key]) || 0
  const lastPoint = data[data.length - 1]
  const max = Math.max(
    1,
    ...data.flatMap((d) => series.map((s) => value(d, s.key))),
  )
  const top = niceMax(max)
  const plot = Math.max(1, height - 10 - 30) // top margin, x axis
  const ends = series
    .map((s) => ({ key: s.key, y: plot * (1 - value(lastPoint, s.key) / top) }))
    .filter((e) => value(lastPoint, e.key) > 0)
    .sort((a, b) => a.y - b.y)
  const shifts: Record<string, number> = {}
  let previous = -Infinity
  for (const e of ends) {
    const placed = Math.max(e.y, previous + LABEL_GAP)
    shifts[e.key] = placed - e.y
    previous = placed
  }
  return shifts
}

/** The axis' top value: the maximum rounded up to a 1, 2, 2.5 or 5 step, as the chart rounds it. */
function niceMax(max: number) {
  const raw = max / 4
  const power = 10 ** Math.floor(Math.log10(raw))
  const step =
    [1, 2, 2.5, 5, 10].map((m) => m * power).find((s) => s >= raw) ?? raw
  return Math.max(Math.ceil(max / Math.max(1, step)) * Math.max(1, step), max)
}
