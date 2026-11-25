import type {
  EvalCase,
  EvalCaseBody,
  EvalCaseRow,
  Evaluation,
  EvaluationState,
} from '@/api/v6/agentEvaluation'

/**
 * Pure helpers of the Evaluation tab: how a case is shown in the inline form
 * and sent back. No pass/fail rule lives here: right/different, the meters,
 * the thresholds and the gate all come from the server.
 */

export interface CaseForm {
  /** The expected decision as plain text (stored as `{decision}`). */
  decision: string
  /** One `name: value` per line. */
  fields: string
  important: boolean
  message: string
  name: string
  notes: string
}

export const EMPTY_CASE_FORM: CaseForm = {
  decision: '',
  fields: '',
  important: false,
  message: '',
  name: '',
  notes: '',
}

const text = (v: unknown) =>
  v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v)

export const caseToForm = (c: EvalCase): CaseForm => ({
  decision: text(c.expected?.decision),
  fields: Object.entries(c.inputs.fields ?? {})
    .map(([k, v]) => `${k}: ${text(v)}`)
    .join('\n'),
  important: c.important,
  message: text(c.inputs.message),
  name: c.name,
  notes: c.notes,
})

/**
 * Reads `name: value` lines. A value the person did not change keeps the
 * type it had (a number stays a number); a new or changed value is sent as
 * text and the server reads it.
 */
export const parseFieldLines = (
  lines: string,
  before: Record<string, unknown> = {},
): { fields: Record<string, unknown>; problems: string[] } => {
  const fields: Record<string, unknown> = {}
  const problems: string[] = []
  lines.split('\n').forEach((raw) => {
    const line = raw.trim()
    if (!line) return
    const at = line.indexOf(':')
    if (at <= 0) {
      problems.push(line)
      return
    }
    const key = line.slice(0, at).trim()
    const value = line.slice(at + 1).trim()
    fields[key] =
      key in before && text(before[key]) === value ? before[key] : value
  })
  return { fields, problems }
}

/** The body of an add or a change. Other keys of `expected` and `inputs` (files, ticket) are kept. */
export const formToBody = (
  form: CaseForm,
  original?: EvalCase,
): { body: EvalCaseBody; problems: string[] } => {
  const { fields, problems } = parseFieldLines(
    form.fields,
    original?.inputs.fields ?? {},
  )
  const inputs: Record<string, unknown> = { ...(original?.inputs ?? {}) }
  delete inputs.message
  delete inputs.fields
  if (form.message.trim()) inputs.message = form.message.trim()
  if (Object.keys(fields).length) inputs.fields = fields
  const expected: Record<string, unknown> = { ...(original?.expected ?? {}) }
  delete expected.decision
  if (form.decision.trim()) expected.decision = form.decision.trim()
  return {
    body: {
      expected: Object.keys(expected).length ? expected : null,
      important: form.important,
      inputs,
      name: form.name.trim(),
      notes: form.notes.trim(),
    },
    problems,
  }
}

export const isRunning = (e?: Evaluation | null) => e?.state === 'running'

export const progressPercent = (e: Evaluation) =>
  e.progress.total > 0
    ? Math.min(100, Math.round((e.progress.done / e.progress.total) * 100))
    : 0

/** A share from the server (0..1) as a whole percentage, or a dash. */
export const percent = (value: null | number | undefined) =>
  value == null ? '–' : `${Math.round(value * 100)}%`

export const isFailedRow = (row: EvalCaseRow) =>
  row.result === 'different' || row.result === 'error'

/** Wrong cases first (important ones before others), then the rest in server order. */
export const sortRows = (rows: EvalCaseRow[]) =>
  rows
    .map((row, i) => ({ i, row }))
    .sort((a, b) => {
      const fa = isFailedRow(a.row) ? 0 : 1
      const fb = isFailedRow(b.row) ? 0 : 1
      if (fa !== fb) return fa - fb
      if (fa === 0 && a.row.important !== b.row.important)
        return a.row.important ? -1 : 1
      return a.i - b.i
    })
    .map((x) => x.row)

export const FINISHED_STATES: EvaluationState[] = [
  'cancelled',
  'completed',
  'failed',
  'stopped',
]

/** The tabs a "Why?" suggestion may point at (the server sends one of these). */
export const SUGGESTION_TABS = ['checks', 'instructions', 'skills', 'tables']

// ------------------------------------------------------------------ import

/**
 * Sample files for "Import cases", in the formats the import route reads
 * (contracts/agent-builder/evaluation-api.md, "Import formats"). Every other
 * CSV column becomes a field.
 */
export const IMPORT_SAMPLES = {
  csv:
    'name,message,expected,tags,important,notes,amount\n' +
    'Small office order,Please approve 3 office chairs.,approve,smoke,yes,Below the limit,450\n' +
    'Large desk order,Order 40 standing desks.,reject,,no,Above the limit,52000\n',
  json: `${JSON.stringify(
    [
      {
        expected: 'approve',
        fields: { amount: 450 },
        important: true,
        message: 'Please approve 3 office chairs.',
        name: 'Small office order',
        notes: 'Below the limit',
        tags: ['smoke'],
      },
      {
        expected: 'reject',
        fields: { amount: 52000 },
        message: 'Order 40 standing desks.',
        name: 'Large desk order',
      },
    ],
    null,
    2,
  )}\n`,
} as const

/** A `data:` link for a sample file (no object URL to revoke, nothing to clean up). */
export const sampleHref = (format: keyof typeof IMPORT_SAMPLES) =>
  `data:${format === 'csv' ? 'text/csv' : 'application/json'};charset=utf-8,${encodeURIComponent(IMPORT_SAMPLES[format])}`

/** The import format a file name suggests, or null when it suggests none. */
export const formatOfFile = (name: string): 'csv' | 'json' | null =>
  /\.json$/i.test(name) ? 'json' : /\.(csv|txt)$/i.test(name) ? 'csv' : null

/** The expected decision of an imported row, as text. */
export const expectedText = (expected: null | Record<string, unknown>) =>
  expected?.decision == null ? '' : String(expected.decision)
