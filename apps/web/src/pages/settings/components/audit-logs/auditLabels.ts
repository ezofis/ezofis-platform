import type { AuditEventRow } from '@/api/v6/auditLogs'

/** Plain words and icons for the log database's codes (scripts/postgres/CreateAuditLogDatabase.sql). */

export const CATEGORY_ICONS: Record<string, string> = {
  access: 'lucide:shield',
  agent: 'lucide:sparkles',
  billing: 'lucide:credit-card',
  connector: 'lucide:plug',
  data: 'lucide:database',
  security: 'lucide:shield-alert',
  sign_in: 'lucide:log-in',
  system: 'lucide:cpu',
  users: 'lucide:user-cog',
  workflow: 'lucide:workflow',
  settings: 'lucide:settings',
}

export const CATEGORY_VALUES = [
  'users',
  'access',
  'sign_in',
  'workflow',
  'data',
  'agent',
  'connector',
  'settings',
  'billing',
  'system',
] as const

export type Tone = 'good' | 'review' | 'warn' | 'bad' | 'muted'

/** Result first (what happened), then severity. */
export function eventTone(e: Pick<AuditEventRow, 'result' | 'severity'>): Tone {
  if (e.result === 'failed' || e.result === 'denied') return 'bad'
  if (e.result === 'review') return 'review'
  if (e.severity === 'critical' || e.severity === 'error') return 'bad'
  if (e.severity === 'warning') return 'warn'
  return 'good'
}

export const TONE_CLASS: Record<Tone, string> = {
  bad: 'border-red-5 bg-red-2 text-red-11',
  good: 'border-green-5 bg-green-2 text-green-11',
  muted: 'border-gray-4 bg-gray-2 text-gray-11',
  review: 'border-primary-7 bg-primary-2 text-primary-11',
  warn: 'border-orange-5 bg-orange-2 text-orange-11',
}

/** "1.2 s", "850 ms", "2 min 5 s". */
export function formatDuration(ms: number | null | undefined) {
  if (ms == null) return ''
  if (ms < 1000) return `${ms} ms`
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(1)} s`
  const m = Math.floor(s / 60)
  return `${m} min ${Math.round(s - m * 60)} s`
}

export function initials(name: string | null | undefined) {
  const parts = (name || '').trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  return (parts[0][0] + (parts[1]?.[0] ?? '')).toUpperCase()
}

/** Text for a value from changes/evidence/context. */
export function show(value: unknown): string {
  if (value == null || value === '') return '-'
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean')
    return String(value)
  return JSON.stringify(value)
}

const ID_LIKE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ID_IN_TEXT =
  /\b(ticket )?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi

/** Older entries named a ticket by its id ("finished on ticket 3ca3…"): show "a ticket" instead. */
export function eventTitle(e: Pick<AuditEventRow, 'targetName' | 'title'>) {
  return e.title
    .replace(ID_IN_TEXT, (_, ticket?: string) =>
      ticket
        ? readable(e.targetName)
          ? `ticket ${e.targetName}`
          : 'a ticket'
        : '',
    )
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/** A value a customer can read: internal ids (GUIDs) are left out. */
export function readable(value: string | null | undefined) {
  const v = value?.trim()
  return v && !ID_LIKE.test(v) ? v : undefined
}

/** What an entry is about: its name (a request number), never an internal id. */
export function targetLabel(e: Pick<AuditEventRow, 'targetId' | 'targetName'>) {
  return readable(e.targetName) ?? readable(e.targetId)
}

const PLACE_ICONS: Record<string, string> = {
  folder: 'lucide:folder',
  workflow: 'lucide:workflow',
}

/** The workflow or folder an entry happened in, with the sidebar's icon for it; null when neither. */
export function auditPlace(e: Pick<AuditEventRow, 'place' | 'placeType'>) {
  const icon = e.placeType ? PLACE_ICONS[e.placeType] : undefined
  return icon && e.place ? { icon, name: e.place } : null
}

/** "5,760 (4,850 in · 910 out)": the AI tokens the run used, or '' when none were recorded. */
export function tokenText(run: {
  inputTokens: null | number
  outputTokens: null | number
}) {
  const input = run.inputTokens ?? 0
  const output = run.outputTokens ?? 0
  if (input + output === 0) return ''
  const n = (v: number) => v.toLocaleString()
  return `${n(input + output)} (${n(input)} in · ${n(output)} out)`
}
