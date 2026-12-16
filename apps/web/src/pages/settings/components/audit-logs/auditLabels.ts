import type { AuditEventRow, AuditRunStep } from '@/api/v6/auditLogs'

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

/** A step as a customer reads it: plain words, an icon for what it did, retries folded into one. */
export type CustomerStep = AuditRunStep & { icon: string }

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

const TOOL_WORDS: Record<string, string> = {
  detect_headings: 'Found the headings',
  input_notes: 'Read the notes',
  list_attachments: 'Checked the attachments',
  read_attachment: 'Read the attachment',
  read_document: 'Read the document',
  read_email: 'Read the email',
  read_form_fields: 'Read the form fields',
  submit_output: 'Gave its answer',
}

const VERBS: Array<[RegExp, string, string]> = [
  [/^(read|extract|ocr)_/, 'Read the', 'lucide:file-text'],
  [/^list_/, 'Checked the', 'lucide:list'],
  [/^(get|lookup|fetch|load)_/, 'Looked up the', 'lucide:search'],
  [/^(search|find)_/, 'Searched for', 'lucide:search'],
  [/^(detect|classify)_/, 'Found the', 'lucide:scan-text'],
  [/^(check|validate|verify|match)_/, 'Checked the', 'lucide:list-checks'],
  [/^(create|add|insert)_/, 'Added the', 'lucide:plus'],
  [/^(update|set|edit)_/, 'Updated the', 'lucide:pencil'],
  [/^(send|notify|email)_/, 'Sent the', 'lucide:send'],
  [/^(route|move|assign)_/, 'Moved the', 'lucide:arrow-right'],
]

function stepWords(name: string): { icon: string; words: string } | null {
  const tool = name.startsWith('Tool: ') ? name.slice(6).trim() : null
  if (name === 'AI call' || name === 'Tool call') return null
  if (name === 'Check result')
    return { icon: 'lucide:list-checks', words: 'Checked the answer' }
  if (name === 'Fix result')
    return {
      icon: 'lucide:refresh-cw',
      words: 'Fixed the answer automatically',
    }
  const code = tool ?? (/^[a-z0-9]+(_[a-z0-9]+)+$/.test(name) ? name : null)
  if (!code) return { icon: 'lucide:circle-dot', words: name }
  if (TOOL_WORDS[code])
    return {
      icon: code.startsWith('read') ? 'lucide:file-text' : 'lucide:list-checks',
      words: TOOL_WORDS[code],
    }
  for (const [re, verb, icon] of VERBS)
    if (re.test(code))
      return {
        icon,
        words: `${verb} ${code.replace(re, '').replace(/_/g, ' ')}`,
      }
  const plain = code.replace(/_/g, ' ')
  return {
    icon: 'lucide:circle-dot',
    words: plain[0].toUpperCase() + plain.slice(1),
  }
}

const ordinal = (n: number) => (n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`)

/**
 * The run's steps for the customer (the design's "Read the RFQ", "Matched items to price list"):
 * AI calls are left out (their time and tokens are in the result), tool names become plain words,
 * and a step tried again in a row is one step ("worked on the 3rd try").
 */
export function customerSteps(steps: AuditRunStep[]): CustomerStep[] {
  const out: Array<CustomerStep & { failedTries: number; tries: number }> = []
  let aiMs = 0
  let aiFailed = false
  for (const s of steps) {
    const words = stepWords(s.name)
    if (!words) {
      aiMs += s.durationMs ?? 0
      aiFailed = s.status === 'failed'
      continue
    }
    const prev = out[out.length - 1]
    if (prev && prev.name === words.words) {
      prev.tries += 1
      if (prev.status === 'failed') prev.failedTries += 1
      prev.durationMs = (prev.durationMs ?? 0) + (s.durationMs ?? 0) || null
      prev.status = s.status
      prev.summary = s.summary ?? prev.summary
      prev.evidence = s.evidence ?? prev.evidence
      prev.errorMessage = s.errorMessage ?? prev.errorMessage
      continue
    }
    out.push({
      ...s,
      failedTries: 0,
      icon: words.icon,
      name: words.words,
      tries: 1,
    })
  }
  if (out.length === 0 && steps.length > 0)
    return [
      {
        ...steps[0],
        durationMs: aiMs || null,
        icon: 'lucide:sparkles',
        name: 'AI worked on it',
        status: aiFailed ? 'failed' : 'done',
        summary: null,
      },
    ]
  return out.map(({ failedTries, tries, ...s }) => {
    if (tries === 1) return s
    const note =
      s.status === 'failed'
        ? `Did not work after ${tries} tries`
        : failedTries > 0
          ? `Worked on the ${ordinal(failedTries + 1)} try`
          : `Done ${tries} times`
    return { ...s, summary: s.summary ? `${s.summary} · ${note}` : note }
  })
}
