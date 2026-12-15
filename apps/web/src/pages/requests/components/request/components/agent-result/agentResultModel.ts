// Pure model behind AgentResultView (P2-G): turns a run's `output`, the agent's
// output JSON Schema and its `x-display` hints into sections the view draws.
// No React and no i18n here, so every rule is unit-tested on the P2-0 fixtures.
// A missing hint is never an error: order falls back to schema property order,
// labels to humanised names and layouts to the JSON type.
import type {
  AgentChip,
  AgentRerunResponse,
  AgentRunEnvelope,
  AgentTone,
  InstanceAgentRun,
} from '@/api/v6/agentRuns'

export type NormalisedWarning = {
  level: 'error' | 'info' | 'warn'
  message: string
  path?: string
  ruleId?: string
}

export type ResultColumn = {
  format?: string
  label: string
  path: string
  width?: number
}

export type ResultField = {
  columns: ResultColumn[]
  editable: boolean
  format?: string
  hint: XDisplay
  key: string
  kind: ResultKind
  label: string
  ruleIds: boolean
  value: unknown
  warning: boolean
}

export type ResultKind =
  | 'chips'
  | 'evidence'
  | 'kv'
  | 'list'
  | 'scalar'
  | 'table'
  | 'text'
  | 'variants'

export type ResultSection = {
  fields: ResultField[]
  title: string
}

export type StatusMap = Record<string, AgentChip>

export type XDisplay = {
  columns?: Array<{
    format?: string
    label?: string
    path: string
    width?: number
  }>
  currency?: string
  editable?: boolean
  evidence?: boolean
  format?: string
  headline?: boolean
  hidden?: boolean
  label?: string
  layout?: string
  order?: number
  rule_id?: boolean
  section?: string
  tone?: AgentTone
  warning?: boolean
}

type Schema = {
  'items'?: Schema
  'properties'?: Record<string, Schema>
  'type'?: string | string[]
  'x-display'?: XDisplay
}

const ACRONYMS = new Set(['ocr', 'id', 'url', 'pdf', 'po', 'sku', 'rfq'])

export const humanize = (key: string): string => {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_\-.]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
  if (words.length === 0) return key
  return words
    .map((w, i) => {
      const lower = w.toLowerCase()
      if (ACRONYMS.has(lower)) return lower.toUpperCase()
      return i === 0 ? lower.charAt(0).toUpperCase() + lower.slice(1) : lower
    })
    .join(' ')
}

const typeOf = (schema: Schema | undefined, value: unknown): string => {
  const declared = Array.isArray(schema?.type)
    ? schema?.type.find((t) => t !== 'null')
    : schema?.type
  if (declared) return declared
  if (Array.isArray(value)) return 'array'
  if (value === null || value === undefined) return 'null'
  return typeof value
}

const isEmpty = (value: unknown) =>
  value === null ||
  value === undefined ||
  value === '' ||
  (Array.isArray(value) && value.length === 0) ||
  (typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value as object).length === 0)

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

const looksLikeEvidence = (v: unknown) =>
  isPlainObject(v) && 'quote' in v && ('doc_id' in v || 'page' in v)

export const columnsFor = (
  hint: XDisplay,
  itemSchema: Schema | undefined,
  rows: unknown[],
): ResultColumn[] => {
  if (hint.columns?.length) {
    return hint.columns.map((c) => ({
      format: c.format,
      label: c.label ?? humanize(c.path.split('.').pop() || c.path),
      path: c.path,
      width: c.width,
    }))
  }
  const props = itemSchema?.properties
  const keys = props
    ? Object.keys(props).filter((k) => {
        const t = typeOf(props[k], undefined)
        return t !== 'object' && t !== 'array' && !props[k]['x-display']?.hidden
      })
    : Array.from(
        new Set(
          rows.flatMap((r) =>
            isPlainObject(r)
              ? Object.keys(r).filter(
                  (k) => !isPlainObject(r[k]) && !Array.isArray(r[k]),
                )
              : [],
          ),
        ),
      )
  return keys.map((k) => ({
    format: props?.[k]?.['x-display']?.format,
    label: props?.[k]?.['x-display']?.label ?? humanize(k),
    path: k,
  }))
}

const resolveKind = (
  hint: XDisplay,
  schema: Schema | undefined,
  value: unknown,
): ResultKind => {
  const type = typeOf(schema, value)
  if (type === 'array') {
    const arr = Array.isArray(value) ? value : []
    const itemType = typeOf(schema?.items, arr[0])
    if (itemType === 'object' || isPlainObject(arr[0])) {
      if (hint.layout === 'list') return 'list'
      return hint.layout === 'tabs' ? 'variants' : 'table'
    }
    if (hint.layout === 'list') return 'list'
    if (hint.layout === 'chips') return 'chips'
    return arr.every((v) => String(v).length <= 40) ? 'chips' : 'list'
  }
  if (type === 'object') {
    return hint.evidence || looksLikeEvidence(value) ? 'evidence' : 'kv'
  }
  if (type === 'string' && (hint.layout === 'text' || hint.format === 'text')) {
    return hint.layout === 'text' ? 'text' : 'scalar'
  }
  return 'scalar'
}

export const buildSections = (
  schema: Schema | null | undefined,
  output: Record<string, unknown> | null | undefined,
): ResultSection[] => {
  if (!output) return []
  const props = schema?.properties
  const keys = props ? Object.keys(props) : Object.keys(output)
  const schemaHasHints = Boolean(
    props && Object.values(props).some((p) => p['x-display']),
  )
  const bySection = new Map<string, { fields: ResultField[]; order: number }>()
  keys.forEach((key, index) => {
    const propSchema = props?.[key]
    const hint = propSchema?.['x-display'] ?? {}
    if (hint.hidden) return
    // A schema that hints some fields is curated: internal fields without a
    // hint (document ids, raw headings) are not shown.
    if (schemaHasHints && !propSchema?.['x-display']) return
    const value = output[key]
    const warning = Boolean(hint.warning)
    // A warning field with nothing in it is good news: do not draw it.
    if (warning && isEmpty(value)) return
    if (value === undefined && !propSchema) return
    const kind = resolveKind(hint, propSchema, value)
    const arr = Array.isArray(value) ? value : []
    const field: ResultField & { _order: number } = {
      _order: hint.order ?? 1000 + index,
      columns:
        kind === 'table' || kind === 'variants'
          ? columnsFor(hint, propSchema?.items, arr)
          : [],
      editable: Boolean(hint.editable),
      format: hint.format,
      hint,
      key,
      kind,
      label: hint.label ?? humanize(key),
      ruleIds: Boolean(hint.rule_id),
      value,
      warning,
    }
    const title = hint.section || 'Details'
    const entry = bySection.get(title) ?? {
      fields: [],
      order: Number.MAX_SAFE_INTEGER,
    }
    entry.fields.push(field)
    entry.order = Math.min(entry.order, index)
    bySection.set(title, entry)
  })
  return Array.from(bySection.entries())
    .sort((a, b) => a[1].order - b[1].order)
    .map(([title, { fields }]) => ({
      fields: (fields as Array<ResultField & { _order: number }>)
        .sort((a, b) => a._order - b._order)
        .map(({ _order: _unused, ...rest }) => rest),
      title,
    }))
}

// ---- value formatting ------------------------------------------------------

export const formatScalar = (
  value: unknown,
  format: string | undefined,
  opts: { currency?: string | null; locale?: string } = {},
): string => {
  if (value === null || value === undefined || value === '') return '—'
  const locale = opts.locale
  switch (format) {
    case 'percent': {
      const n = Number(value)
      if (!Number.isFinite(n)) return String(value)
      const pct = Math.abs(n) <= 1 ? n * 100 : n
      return `${Math.round(pct)}%`
    }
    case 'currency': {
      const n = Number(value)
      if (!Number.isFinite(n)) return String(value)
      const code = (opts.currency || '').toUpperCase()
      try {
        return new Intl.NumberFormat(locale, {
          currency: code.length === 3 ? code : undefined,
          maximumFractionDigits: 2,
          minimumFractionDigits: 2,
          style: code.length === 3 ? 'currency' : 'decimal',
        }).format(n)
      } catch {
        return String(value)
      }
    }
    case 'number':
    case 'integer': {
      const n = Number(value)
      return Number.isFinite(n)
        ? n.toLocaleString(locale, {
            maximumFractionDigits: format === 'integer' ? 0 : 2,
          })
        : String(value)
    }
    case 'date':
    case 'datetime': {
      const d = new Date(String(value))
      if (Number.isNaN(d.getTime())) return String(value)
      // Date-only ISO strings are calendar dates: do not shift them by zone.
      const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(String(value))
      return format === 'date' || dateOnly
        ? d.toLocaleDateString(
            locale,
            dateOnly ? { timeZone: 'UTC' } : undefined,
          )
        : d.toLocaleString(locale)
    }
    case 'status':
      return humanize(String(value))
    default:
      return typeof value === 'object' ? JSON.stringify(value) : String(value)
  }
}

export const toneForStatus = (
  value: unknown,
  statusMap?: StatusMap | null,
): AgentTone => {
  const raw = String(value ?? '').trim()
  const mapped = statusMap?.[raw] ?? statusMap?.[raw.toUpperCase()]
  if (mapped) return mapped.tone
  const v = raw.toLowerCase().replace(/[\s-]+/g, '_')
  if (['ok', 'prepared', 'qualify', 'succeeded', 'exact', 'done'].includes(v))
    return 'success'
  if (
    [
      'partial',
      'needs_review',
      'review',
      'ambiguous',
      'needs_ocr',
      'warn',
      'warning',
    ].includes(v)
  )
    return 'warning'
  if (['failed', 'disqualify', 'unreadable', 'error'].includes(v))
    return 'danger'
  if (['running', 'queued', 'info'].includes(v)) return 'info'
  return 'neutral'
}

// ---- run level -------------------------------------------------------------

export const normaliseWarnings = (
  run: Pick<AgentRunEnvelope, 'review' | 'warnings'>,
): NormalisedWarning[] => {
  const out: NormalisedWarning[] = []
  // A validator hold can appear both as a run warning (level "block") and as a
  // review error: show it once.
  const seen = new Set<string>()
  const add = (w: NormalisedWarning) => {
    const key = `${w.ruleId ?? ''}|${w.path ?? ''}|${w.message}`
    if (seen.has(key)) return
    seen.add(key)
    out.push(w)
  }
  for (const w of run.warnings ?? []) {
    add({
      level:
        w.level === 'error' || w.level === 'block'
          ? 'error'
          : w.level === 'info'
            ? 'info'
            : 'warn',
      message: w.msg ?? '',
      path: w.path,
      ruleId: w.rule,
    })
  }
  for (const e of run.review?.errors ?? []) {
    add({
      level: 'error',
      message: e.message ?? '',
      path: e.path,
      ruleId: e.id,
    })
  }
  return out
}

const STATUS_CHIPS: Record<string, AgentChip> = {
  failed: { label: 'Failed', tone: 'danger' },
  queued: { label: 'Queued', tone: 'info' },
  review: { label: 'Needs review', tone: 'warning' },
  running: { label: 'Running', tone: 'info' },
  succeeded: { label: 'Done', tone: 'success' },
}

export const chipForRun = (
  run: AgentRunEnvelope,
  statusMap?: StatusMap | null,
): AgentChip => {
  if (run.status === 'failed') return STATUS_CHIPS.failed
  if (run.status === 'running' || run.status === 'queued')
    return STATUS_CHIPS[run.status]
  if (run.display?.chip) return run.display.chip
  if (run.outcome && statusMap?.[run.outcome]) return statusMap[run.outcome]
  if (run.outcome)
    return { label: humanize(run.outcome), tone: toneForStatus(run.outcome) }
  return (
    STATUS_CHIPS[run.status] ?? { label: humanize(run.status), tone: 'neutral' }
  )
}

export const isRunActive = (run: AgentRunEnvelope | undefined | null) =>
  run?.status === 'running' || run?.status === 'queued'

/**
 * The Retry button of a failed step: the step's run failed, the request is still waiting at that step, the person may edit agents and no
 * re-run is already going. A step the request has moved on from, or a run that is still working, is never offered a retry (no double run).
 */
export const canRetryAgentStep = (args: {
  canEdit: boolean
  nodeIsCurrent: boolean
  rerunning: boolean
  run: AgentRunEnvelope | undefined | null
}) =>
  args.run?.status === 'failed' &&
  args.nodeIsCurrent &&
  args.canEdit &&
  !args.rerunning

/** Newest attempt per node. The endpoint already does this; be safe anyway. */
export const latestRunByActivity = (
  runs: InstanceAgentRun[],
): Record<string, InstanceAgentRun> => {
  const out: Record<string, InstanceAgentRun> = {}
  for (const r of runs) {
    const prev = out[r.activityId]
    if (
      !prev ||
      r.attempt > prev.attempt ||
      (r.attempt === prev.attempt && r.createdAt > prev.createdAt)
    ) {
      out[r.activityId] = r
    }
  }
  return out
}

/** 0..1 score -> 0..100 for the header badge (the header ring takes percent). */
export const scorePercent = (score: number | null | undefined) =>
  score === null || score === undefined || !Number.isFinite(score)
    ? undefined
    : Math.round(score <= 1 ? score * 100 : score)

export const formatDuration = (ms: number | undefined) => {
  if (!ms || ms < 0) return '—'
  if (ms < 1000) return `${ms} ms`
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(1)} s`
  return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`
}

/** Warnings that count for the run card: run warnings, review errors, flagged non-empty fields. */
export const countAttention = (
  run: AgentRunEnvelope,
  sections: ResultSection[],
): number => {
  let n = normaliseWarnings(run).length
  for (const s of sections)
    for (const f of s.fields)
      if (f.warning)
        n += Array.isArray(f.value)
          ? f.value.length
          : isEmpty(f.value) || f.value === false
            ? 0
            : 1
  return n
}

// ---- variants / compare ------------------------------------------------------

export type CompareRow = { key: string; label: string; values: unknown[] }

export const variantTitle = (item: unknown, index: number): string => {
  if (isPlainObject(item)) {
    for (const k of ['name', 'title', 'label', 'variant', 'id']) {
      const v = item[k]
      if (typeof v === 'string' && v) return v
    }
  }
  return `#${index + 1}`
}

export const buildCompareRows = (
  items: unknown[],
  columns: ResultColumn[],
): CompareRow[] => {
  const objs = items.filter(isPlainObject)
  const cols = columns.length ? columns : columnsFor({}, undefined, objs)
  return cols.map((c) => ({
    key: c.path,
    label: c.label,
    values: objs.map((o) => o[c.path] ?? null),
  }))
}

export const rowDiffers = (row: CompareRow) =>
  new Set(row.values.map((v) => JSON.stringify(v))).size > 1

export { isEmpty as isEmptyValue, isPlainObject }

// ---- ticket header -----------------------------------------------------------

export type GenericHeaderFacts = {
  amount: number | null
  currency: string | null
  /** The newest finished run's result for the header chip (its display chip, else its outcome: NOT_MATCHED -> Not Matched). */
  decision: string
  insight: string
  /** 0..100, what the header ring takes. */
  score: number | undefined
}

/** `NOT_MATCHED` -> `Not Matched` (what the ticket header chip shows). */
export const outcomeLabel = (outcome: string) =>
  outcome
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .trim()

/**
 * Header amount, score badge, result chip and AI-insight text from the stored
 * runs: each fact comes from the newest finished run that has it, so a later
 * node without an amount does not blank the amount an earlier node produced.
 */
export const genericHeaderFacts = (
  runs: InstanceAgentRun[],
): GenericHeaderFacts => {
  const finished = runs
    .filter((r) => r.run.status === 'succeeded' || r.run.status === 'review')
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  const first = (
    pick: (r: AgentRunEnvelope) => number | string | null | undefined,
  ) => {
    for (const r of finished) {
      const v = pick(r.run)
      if (v !== null && v !== undefined && v !== '') return v
    }
    return null
  }
  const amount = first((r) => r.display?.headline_amount)
  const score = first((r) => r.display?.score)
  const decision = first(
    (r) =>
      r.display?.chip?.label || (r.outcome ? outcomeLabel(r.outcome) : null),
  )
  return {
    amount: amount === null ? null : Number(amount),
    currency: first((r) => r.display?.currency) as string | null,
    decision: String(decision ?? ''),
    insight: String(first((r) => r.display?.insight ?? r.insight) ?? ''),
    score: scorePercent(score === null ? null : Number(score)),
  }
}

export type RerunToast = {
  /** The failure text from the run (kind: message), when there is one. */
  detail?: string
  kind: 'failed' | 'review' | 'started'
  variant: 'error' | 'success' | 'warning'
}

/**
 * What to tell the person after a re-run call that answered 200: the call answers 200 even when the new run failed or went to review, so the
 * toast follows the run's own status (success only for a succeeded run), never the HTTP status alone.
 */
export const rerunToast = (data: AgentRerunResponse): RerunToast => {
  const status = String(data.status ?? '').toLowerCase()
  const error = data.run?.error ?? undefined
  if (status === 'failed')
    return { detail: error || undefined, kind: 'failed', variant: 'error' }
  if (status === 'review')
    return { detail: error || undefined, kind: 'review', variant: 'warning' }
  return { kind: 'started', variant: 'success' }
}

/**
 * The agent data a ticket's Overview gets when a generic Agent step writes the
 * AP result (node setting `apResult.enabled`): the saved AP result row, the
 * same object the old AP Agent's tickets show (duplicate card, field scores,
 * line matching, back order, PO source). The run's header facts only fill
 * what the row does not have. Null when there is no AP result row, so the
 * caller keeps its usual header-only data (other agents are unchanged).
 */
export const apResultAgentData = (
  apRow: Record<string, unknown> | null | undefined,
  header: GenericHeaderFacts,
): Record<string, unknown> | null => {
  if (!apRow || typeof apRow !== 'object' || Object.keys(apRow).length === 0)
    return null
  const isBlank = (v: unknown) => v === null || v === undefined || v === ''
  return {
    ...apRow,
    decision: isBlank(apRow.decision)
      ? header.decision || undefined
      : apRow.decision,
    reason: isBlank(apRow.reason) ? header.insight || undefined : apRow.reason,
    score: isBlank(apRow.score) ? header.score : apRow.score,
  }
}
