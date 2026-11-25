import { axiosV6 } from '../axios'

/**
 * Evaluation API of the Agents module (contracts/agent-builder/evaluation-api.md):
 * test sets and cases, the estimate before a run, start / progress / results,
 * the plain "why" of a case, and the meters of publish readiness. The server
 * owns every rule (thresholds, the minimum number of cases, right/different,
 * whether the gate passes); this file only calls the routes and reshapes the
 * snake_case answers. `admin` blocks arrive only for a Tenant Admin or staff.
 */

const BASE = '/agent-builder'

// ------------------------------------------------------------------ types

export type CaseResult = 'different' | 'error' | 'not_run' | 'right'

export interface EvalCase {
  expected: null | Record<string, unknown>
  id: string
  important: boolean
  inputs: EvalCaseInputs
  name: string
  notes: string
  tags: string[]
  testSetId: string
  createdAt?: string
  /** `dev` or `holdout`; only sent to an admin. */
  kind?: string
  source?: string
}

export interface EvalCaseBody {
  name: string
  expected?: null | Record<string, unknown>
  important?: boolean
  inputs?: EvalCaseInputs
  notes?: string
  tags?: string[]
}

export interface EvalCaseInputs {
  /** Files or a ticket: saved from the run panel; not evaluable yet. */
  [key: string]: unknown
  fields?: Record<string, unknown>
  message?: string
}

export interface EvalCaseRow {
  caseId: string
  important: boolean
  name: string
  result: CaseResult
  runs: number
  runsRight: number
  whyShort: string
}

export interface EvalCaseWhy {
  case: { id: string; important: boolean; name: string }
  expected: unknown
  got: unknown
  reasons: string[]
  result: CaseResult
  steps: string[]
  suggestion: null | { tab: string; text: string }
  summary: string
}

export type EvalErrorCode =
  | 'case_exists'
  | 'case_in_use'
  | 'cases_need_files'
  | 'evaluation_running'
  | 'forbidden'
  | 'invalid'
  | 'no_cases'
  | 'set_exists'
  | 'set_in_use'
  | 'too_many_evaluations'
  | 'unknown'

export interface EvalEstimate {
  cases: number
  casesNeedFiles: string[]
  /** True when only named cases would run (never counts for publishing). */
  partial: boolean
  problems: string[]
  ready: boolean
  runs: number
  timeText: string
  version: EvalVersion | null
  admin?: {
    capTotal: null | number
    tokensTypical: null | number
    withinCap: boolean | null
  }
}

export type EvalImportFormat = 'csv' | 'json'

/** One good row of an import check, as the server read it. */
export interface EvalImportPreviewRow {
  expected: null | Record<string, unknown>
  important: boolean
  inputs: EvalCaseInputs
  name: string
  row: number
  tags: string[]
}

export interface EvalImportResult {
  check: boolean
  created: number
  preview: EvalImportPreviewRow[]
  problems: { message: string; row: number }[]
  skipped: number
  wouldCreate: number
}

export interface EvalMeter {
  ok: boolean
  threshold: number
  /** Share from 0 to 1; null when nothing was measured. */
  value: null | number
  count?: number
}

export interface EvalMeters {
  cases: { count: number; minimum: number; ok: boolean }
  correctDecisions: EvalMeter
  importantCases: EvalMeter
}

export interface EvalRunBody {
  /** Only these case ids (a partial run: shown, never used for publishing). */
  cases?: string[]
  repeats?: number
  /** Omit for the open draft (or the live version when there is no draft). */
  versionId?: string
  sets?: string[]
}

export interface EvalTestSet {
  caseCount: number
  description: string
  id: string
  name: string
}

export interface Evaluation {
  cases: EvalCaseRow[]
  finishedAt: null | string
  id: string
  meters: EvalMeters | null
  outOfDate: boolean
  /** Only named cases ran: it never counts for publishing. */
  partial: boolean
  progress: { done: number; total: number }
  startedAt: null | string
  state: EvaluationState
  version: EvalVersion | null
  admin?: { capReached: boolean; tokensUsed: null | number }
}

export type EvaluationState =
  'cancelled' | 'completed' | 'failed' | 'running' | 'stopped'

export interface EvalVersion {
  id: string
  number: number
  state: string
}

/** Readiness as the Evaluation tab shows it: the meters with the account's thresholds. */
export interface ReadinessMeters {
  canPublish: boolean
  evaluation: null | {
    finishedAt: null | string
    id: string
    outOfDate: boolean
    state: string
  }
  headline: string
  meters: EvalMeters | null
  state: 'blocked' | 'passing' | 'published'
}

// ------------------------------------------------------------------ errors

const KNOWN: EvalErrorCode[] = [
  'case_exists',
  'case_in_use',
  'cases_need_files',
  'evaluation_running',
  'forbidden',
  'invalid',
  'no_cases',
  'set_exists',
  'set_in_use',
  'too_many_evaluations',
]

export class EvalError extends Error {
  /** Case names named by `cases_need_files`. */
  cases: string[]
  code: EvalErrorCode
  /** The server's plain sentence, when it sent one. */
  detail: string
  status: number
  constructor(
    code: EvalErrorCode,
    status: number,
    detail = '',
    cases: string[] = [],
  ) {
    super(detail || code)
    this.code = code
    this.status = status
    this.detail = detail
    this.cases = cases
  }
}

// ------------------------------------------------------------------ helpers

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {}

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

const str = (v: unknown) => (v == null ? '' : String(v))

const num = (v: unknown): null | number =>
  typeof v === 'number' && Number.isFinite(v) ? v : null

const strOrNull = (v: unknown) => (v == null || v === '' ? null : String(v))

/** Reads `{error, detail}` or `{detail: {error, detail}}` from a failed call. */
export const toEvalError = (e: unknown): EvalError => {
  if (e instanceof EvalError) return e
  const response = rec(rec(e).response)
  const status = Number(response.status) || 0
  const data = rec(response.data)
  const inner = rec(data.detail)
  const raw = str(data.error || inner.error)
  const detail =
    typeof data.detail === 'string' ? data.detail : str(inner.detail)
  const code: EvalErrorCode = KNOWN.includes(raw as EvalErrorCode)
    ? (raw as EvalErrorCode)
    : status === 403
      ? 'forbidden'
      : status === 429
        ? 'too_many_evaluations'
        : 'unknown'
  const cases = list(data.cases ?? inner.cases).map(str)
  return new EvalError(code, status, detail, cases)
}

const call = async <T>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn()
  } catch (e) {
    throw toEvalError(e)
  }
}

const RESULTS: CaseResult[] = ['different', 'error', 'not_run', 'right']
const STATES: EvaluationState[] = [
  'cancelled',
  'completed',
  'failed',
  'running',
  'stopped',
]

const version = (v: unknown): EvalVersion | null => {
  const r = rec(v)
  return Object.keys(r).length
    ? { id: str(r.id), number: Number(r.number) || 0, state: str(r.state) }
    : null
}

const meter = (v: unknown): EvalMeter => {
  const r = rec(v)
  return {
    count: num(r.count) ?? undefined,
    ok: r.ok === true,
    threshold: num(r.threshold) ?? 0,
    value: num(r.value),
  }
}

export const normalizeMeters = (raw: unknown): EvalMeters | null => {
  const r = rec(raw)
  if (!Object.keys(r).length) return null
  const c = rec(r.cases)
  return {
    cases: {
      count: Number(c.count) || 0,
      minimum: Number(c.minimum) || 0,
      ok: c.ok === true,
    },
    correctDecisions: meter(r.correct_decisions),
    importantCases: meter(r.important_cases),
  }
}

export const normalizeTestSet = (raw: unknown): EvalTestSet => {
  const r = rec(raw)
  return {
    caseCount:
      Number(r.case_count) || list(r.cases).length || Number(r.caseCount) || 0,
    description: str(r.description),
    id: str(r.id),
    name: str(r.name),
  }
}

export const normalizeCase = (raw: unknown): EvalCase => {
  const r = rec(raw)
  const expected = rec(r.expected)
  return {
    createdAt: strOrNull(r.created_at) ?? undefined,
    expected: Object.keys(expected).length ? expected : null,
    id: str(r.id),
    important: r.important === true,
    inputs: rec(r.inputs) as EvalCaseInputs,
    kind: strOrNull(r.kind) ?? undefined,
    name: str(r.name),
    notes: str(r.notes),
    source: strOrNull(r.source) ?? undefined,
    tags: list(r.tags).map(str),
    testSetId: str(r.test_set_id),
  }
}

export const normalizeEvaluation = (raw: unknown): Evaluation => {
  const top = rec(raw)
  const e = Object.keys(rec(top.evaluation)).length ? rec(top.evaluation) : top
  const progress = rec(e.progress)
  const admin = rec(e.admin)
  return {
    admin: Object.keys(admin).length
      ? {
          capReached: admin.cap_reached === true,
          tokensUsed: num(admin.tokens_used),
        }
      : undefined,
    cases: list(e.cases).map((c) => {
      const x = rec(c)
      return {
        caseId: str(x.case_id),
        important: x.important === true,
        name: str(x.name),
        result: RESULTS.includes(x.result as CaseResult)
          ? (x.result as CaseResult)
          : 'not_run',
        runs: Number(x.runs) || 0,
        runsRight: Number(x.runs_right) || 0,
        whyShort: str(x.why_short),
      }
    }),
    finishedAt: strOrNull(e.finished_at),
    id: str(e.id),
    meters: normalizeMeters(e.meters),
    outOfDate: e.out_of_date === true,
    partial: e.partial === true,
    progress: {
      done: Number(progress.done) || 0,
      total: Number(progress.total) || 0,
    },
    startedAt: strOrNull(e.started_at),
    state: STATES.includes(e.state as EvaluationState)
      ? (e.state as EvaluationState)
      : 'failed',
    version: version(e.version),
  }
}

export const normalizeEstimate = (raw: unknown): EvalEstimate => {
  const r = rec(raw)
  const admin = rec(r.admin)
  const total = rec(admin.tokens_total)
  return {
    admin: Object.keys(admin).length
      ? {
          capTotal: num(admin.cap_total),
          tokensTypical: num(total.typical),
          withinCap:
            typeof admin.within_cap === 'boolean' ? admin.within_cap : null,
        }
      : undefined,
    cases: Number(r.cases) || 0,
    casesNeedFiles: list(r.cases_need_files).map(str),
    partial: r.partial === true,
    problems: list(r.problems).map(str).filter(Boolean),
    ready: r.ready === true,
    runs: Number(r.runs) || 0,
    timeText: str(r.time_text),
    version: version(r.version),
  }
}

export const normalizeWhy = (raw: unknown): EvalCaseWhy => {
  const r = rec(raw)
  const c = rec(r.case)
  const s = rec(r.suggestion)
  return {
    case: { id: str(c.id), important: c.important === true, name: str(c.name) },
    expected: r.expected ?? null,
    got: r.got ?? null,
    reasons: list(r.reasons).map(str).filter(Boolean),
    result: RESULTS.includes(r.result as CaseResult)
      ? (r.result as CaseResult)
      : 'not_run',
    steps: list(r.steps).map(str).filter(Boolean),
    suggestion: Object.keys(s).length
      ? { tab: str(s.tab), text: str(s.text) }
      : null,
    summary: str(r.summary),
  }
}

export const normalizeReadinessMeters = (raw: unknown): ReadinessMeters => {
  const r = rec(raw)
  const ev = rec(r.evaluation)
  const state =
    r.state === 'passing' || r.state === 'published' ? r.state : 'blocked'
  return {
    canPublish: state === 'passing' && r.can_publish === true,
    evaluation: Object.keys(ev).length
      ? {
          finishedAt: strOrNull(ev.finished_at),
          id: str(ev.id),
          outOfDate: ev.out_of_date === true,
          state: str(ev.state),
        }
      : null,
    headline: str(r.headline),
    meters: normalizeMeters(r.meters),
    state,
  }
}

export const normalizeImport = (raw: unknown): EvalImportResult => {
  const r = rec(raw)
  return {
    check: r.check === true,
    created: Number(r.created) || 0,
    preview: list(r.preview).map((p) => {
      const x = rec(p)
      const expected = rec(x.expected)
      return {
        expected: Object.keys(expected).length ? expected : null,
        important: x.important === true,
        inputs: rec(x.inputs) as EvalCaseInputs,
        name: str(x.name),
        row: Number(x.row) || 0,
        tags: list(x.tags).map(str),
      }
    }),
    problems: list(r.problems).map((p) => ({
      message: str(rec(p).message),
      row: Number(rec(p).row) || 0,
    })),
    skipped: Number(r.skipped) || 0,
    wouldCreate: Number(r.would_create) || 0,
  }
}

const caseWire = (body: Partial<EvalCaseBody>) => {
  const out: Record<string, unknown> = {}
  if (body.name !== undefined) out.name = body.name
  if (body.inputs !== undefined) out.inputs = body.inputs
  if (body.expected !== undefined) out.expected = body.expected
  if (body.tags !== undefined) out.tags = body.tags
  if (body.important !== undefined) out.important = body.important
  if (body.notes !== undefined) out.notes = body.notes
  return out
}

const runWire = (body: EvalRunBody) => ({
  cases: body.cases?.length ? body.cases : undefined,
  repeats: body.repeats,
  version_id: body.versionId || undefined,
  sets: body.sets?.length ? body.sets : undefined,
})

const agentPath = (slug: string) => `${BASE}/agents/${encodeURIComponent(slug)}`
const id = encodeURIComponent

// ------------------------------------------------------------------ calls

export const agentEvaluationApi = {
  addCase: (setId: string, body: EvalCaseBody) =>
    call(async () => {
      const { data } = await axiosV6.post(
        `${BASE}/test-sets/${id(setId)}/cases`,
        caseWire(body),
      )
      return normalizeCase(rec(data).case)
    }),
  cancel: (slug: string, evaluationId: string) =>
    call(async () => {
      const { data } = await axiosV6.post(
        `${agentPath(slug)}/evaluations/${id(evaluationId)}/cancel`,
        {},
      )
      return normalizeEvaluation(data)
    }),
  createSet: (slug: string, body: { description?: string; name: string }) =>
    call(async () => {
      const { data } = await axiosV6.post(`${agentPath(slug)}/test-sets`, body)
      return normalizeTestSet(rec(data).test_set)
    }),
  deleteCase: (caseId: string) =>
    call(async () => {
      await axiosV6.delete(`${BASE}/test-cases/${id(caseId)}`)
      return true
    }),

  deleteSet: (setId: string) =>
    call(async () => {
      const { data } = await axiosV6.delete(`${BASE}/test-sets/${id(setId)}`)
      return { casesDeleted: Number(rec(data).cases_deleted) || 0 }
    }),
  // evaluations
  estimate: (slug: string, body: EvalRunBody = {}) =>
    call(async () => {
      const { data } = await axiosV6.post(
        `${agentPath(slug)}/evaluations/estimate`,
        runWire(body),
      )
      return normalizeEstimate(data)
    }),
  get: (slug: string, evaluationId: string) =>
    call(async () => {
      const { data } = await axiosV6.get(
        `${agentPath(slug)}/evaluations/${id(evaluationId)}`,
      )
      return normalizeEvaluation(data)
    }),
  /** Import cases from CSV or JSON text; `check: true` only reads them and stores nothing. */
  importCases: (
    setId: string,
    body: { check: boolean; content: string; format: EvalImportFormat },
  ) =>
    call(async () => {
      const { data } = await axiosV6.post(
        `${BASE}/test-sets/${id(setId)}/import`,
        body,
      )
      return normalizeImport(data)
    }),
  list: (slug: string, limit = 10) =>
    call(async () => {
      const { data } = await axiosV6.get(`${agentPath(slug)}/evaluations`, {
        params: { limit },
      })
      return list(rec(data).evaluations).map(normalizeEvaluation)
    }),
  // cases
  listCases: (setId: string) =>
    call(async () => {
      const { data } = await axiosV6.get(`${BASE}/test-sets/${id(setId)}/cases`)
      return list(rec(data).cases).map(normalizeCase)
    }),

  // test sets
  listSets: (slug: string) =>
    call(async () => {
      const { data } = await axiosV6.get(`${agentPath(slug)}/test-sets`)
      return list(rec(data).test_sets).map(normalizeTestSet)
    }),
  /** Publish readiness with the meters and the account's thresholds. */
  readiness: (slug: string) =>
    call(async () => {
      // The gate bar asks the same URL at the same moment under its own key;
      // without this the shared de-duplication cancels one of the two calls
      // and this tab shows "Could not load the pass rules".
      const { data } = await axiosV6.get(
        `${agentPath(slug)}/publish-readiness`,
        { skipCancellation: true },
      )
      return normalizeReadinessMeters(data)
    }),
  start: (slug: string, body: EvalRunBody = {}) =>
    call(async () => {
      const { data } = await axiosV6.post(
        `${agentPath(slug)}/evaluations`,
        runWire(body),
      )
      return normalizeEvaluation(data)
    }),
  updateCase: (caseId: string, body: Partial<EvalCaseBody>) =>
    call(async () => {
      const { data } = await axiosV6.patch(
        `${BASE}/test-cases/${id(caseId)}`,
        caseWire(body),
      )
      return normalizeCase(rec(data).case)
    }),
  updateSet: (setId: string, body: { description?: string; name?: string }) =>
    call(async () => {
      const { data } = await axiosV6.patch(
        `${BASE}/test-sets/${id(setId)}`,
        body,
      )
      return normalizeTestSet(rec(data).test_set)
    }),
  why: (slug: string, evaluationId: string, caseId: string) =>
    call(async () => {
      const { data } = await axiosV6.get(
        `${agentPath(slug)}/evaluations/${id(evaluationId)}/cases/${id(caseId)}`,
      )
      return normalizeWhy(data)
    }),

  /** One case with its inputs (needs `edit`); used to fill Try it from a case. */
  getCase: (caseId: string) =>
    call(async () => {
      const { data } = await axiosV6.get(`${BASE}/test-cases/${id(caseId)}`)
      return normalizeCase(rec(data).case)
    }),
}

export const agentEvaluationKeys = {
  all: (slug: string) => ['agent-builder', 'evaluation', slug] as const,
  case: (caseId: string) =>
    ['agent-builder', 'evaluation', 'case', caseId] as const,
  cases: (slug: string, setId: string) =>
    ['agent-builder', 'evaluation', slug, 'cases', setId] as const,
  estimate: (slug: string, versionId: string) =>
    ['agent-builder', 'evaluation', slug, 'estimate', versionId] as const,
  evaluation: (slug: string, evaluationId: string) =>
    ['agent-builder', 'evaluation', slug, 'run', evaluationId] as const,
  latest: (slug: string) =>
    ['agent-builder', 'evaluation', slug, 'latest'] as const,
  readiness: (slug: string) =>
    ['agent-builder', 'evaluation', slug, 'readiness'] as const,
  why: (slug: string, evaluationId: string, caseId: string) =>
    ['agent-builder', 'evaluation', slug, 'why', evaluationId, caseId] as const,
  sets: (slug: string) =>
    ['agent-builder', 'evaluation', slug, 'sets'] as const,
}
