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

/** Agent Builder tools in the words of what the agent did with them. */
const TOOL_WORDS: Record<string, { icon: string; words: string }> = {
  add_record: { icon: 'lucide:plus', words: 'Added a missing master record' },
  calculate: { icon: 'lucide:calculator', words: 'Worked out the amounts' },
  change_rows: { icon: 'lucide:pencil', words: 'Updated rows in a table' },
  derive_variant: {
    icon: 'lucide:git-branch',
    words: 'Worked out the variant',
  },
  detect_headings: { icon: 'lucide:scan-text', words: 'Found the headings' },
  find_record: {
    icon: 'lucide:database',
    words: 'Looked it up in the master list',
  },
  find_rows: { icon: 'lucide:table', words: 'Looked up rows in a table' },
  input_notes: { icon: 'lucide:file-text', words: 'Read the notes' },
  list_attachments: {
    icon: 'lucide:paperclip',
    words: 'Checked the attachments',
  },
  load_rule: { icon: 'lucide:book-open', words: 'Read a rule' },
  load_skill: { icon: 'lucide:book-open', words: 'Read its instructions' },
  lookup: { icon: 'lucide:table', words: 'Looked up the reference table' },
  lookup_many: { icon: 'lucide:table', words: 'Looked up the reference table' },
  read_attachment: { icon: 'lucide:paperclip', words: 'Read the attachment' },
  read_document: { icon: 'lucide:file-text', words: 'Read the document' },
  read_email: { icon: 'lucide:mail', words: 'Read the email' },
  read_form_fields: { icon: 'lucide:file-text', words: 'Read the form fields' },
  search_memory: {
    icon: 'lucide:library',
    words: "Searched the agent's documents",
  },
  search_records: {
    icon: 'lucide:search',
    words: 'Searched the master records',
  },
  search_rules: { icon: 'lucide:book-open', words: 'Searched the rule book' },
  search_table: { icon: 'lucide:table', words: 'Searched a table' },
  search_tickets: {
    icon: 'lucide:history',
    words: 'Checked earlier tickets for the same details',
  },
  submit_output: { icon: 'lucide:send', words: 'Prepared its answer' },
  get_rule: { icon: 'lucide:book-open', words: 'Read a rule' },
}

/**
 * A step's line under its name. Older runs kept only a count ("0 tickets", "1 error"): say what it means.
 * The answer step's errors are problems the check found, not a failure of the run.
 */
function stepSummary(code: string | null, summary: string | null) {
  if (!summary) return summary
  const count = /^(\d+) ([A-Za-z][A-Za-z ]*)$/.exec(summary.trim())
  if (!count) return summary
  const n = Number(count[1])
  const what = count[2]
  if (code === 'search_tickets' && /^tickets?( found)?$/.test(what))
    return n === 0
      ? 'No earlier ticket has the same details'
      : n === 1
        ? '1 earlier ticket has the same details'
        : `${n} earlier tickets have the same details`
  if (code === 'find_record' && /^records?( found)?$/.test(what))
    return n === 0
      ? 'No matching entry in the master list'
      : n === 1
        ? 'Found the matching entry in the master list'
        : `Found ${n} matching entries in the master list`
  if (code === 'submit_output' && /^errors?$/.test(what))
    return n === 1
      ? '1 problem found in this answer'
      : `${n} problems found in this answer`
  if (/ found$/.test(what) || /^pages?$/.test(what)) return summary
  return n === 0 ? `No ${what} found` : `${summary} found`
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

/** The tool code of a step ("Tool: find_record" or a bare snake_case name); null for other steps. */
function stepCode(name: string) {
  if (name.startsWith('Tool: ')) return name.slice(6).trim()
  return /^[a-z0-9]+(_[a-z0-9]+)+$/.test(name) ? name : null
}

function stepWords(name: string): { icon: string; words: string } | null {
  if (name === 'AI call' || name === 'Tool call') return null
  if (name === 'Check result')
    return {
      icon: 'lucide:shield-check',
      words: "Checked the answer against the agent's rules",
    }
  if (name === 'Fix result')
    return { icon: 'lucide:refresh-cw', words: 'Corrected the answer' }
  const code = stepCode(name)
  if (!code) return { icon: 'lucide:circle-dot', words: name }
  if (TOOL_WORDS[code]) return TOOL_WORDS[code]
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
    const summary = stepSummary(stepCode(s.name), s.summary)
    out.push({
      ...s,
      failedTries: 0,
      icon: words.icon,
      name: words.words,
      // An answer the check sent back is flagged (orange), not shown as done.
      status:
        s.status === 'done' &&
        summary &&
        /problems? (found|in this answer)/.test(summary)
          ? 'review'
          : s.status,
      summary,
      tries: 1,
    })
  }
  // Older runs did not say what a check found: a check followed by a correction found problems; otherwise it passed.
  out.forEach((s, i) => {
    if (s.summary) return
    const next = out[i + 1]
    if (s.name === stepWords('Check result')!.words) {
      const fixed = next?.name === stepWords('Fix result')!.words
      s.summary = fixed
        ? 'Problems found, sent back to fix'
        : 'All checks passed'
      if (fixed && s.status === 'done') s.status = 'review'
    } else if (s.name === stepWords('Fix result')!.words) {
      s.summary = 'The agent fixed the problems and answered again'
    } else if (
      s.name === TOOL_WORDS.submit_output.words &&
      s.status === 'done'
    ) {
      s.summary = 'Answer accepted'
    }
  })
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
          ? `Did not work at first, worked on the ${ordinal(failedTries + 1)} try`
          : `Done ${tries} times`
    return { ...s, summary: s.summary ? `${s.summary} · ${note}` : note }
  })
}
