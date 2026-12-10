import { axiosV6 } from '../axios'

/**
 * Checks editor of one agent (Phase 4, package P4-4; contract
 * `contracts/agent-builder/checks-api.md`). Bodies are snake_case and are kept
 * exactly as the agents service returns them, so a check built here is stored
 * and reopened without translation. Saving is the draft API's section PUT.
 */

const BASE = '/agent-builder'
const url = (slug: string, rest: string) =>
  `${BASE}/agents/${encodeURIComponent(slug)}/draft/${rest}`

export interface Check {
  id: string
  severity: Severity
  applies_to?: string
  builder?: CheckBuilder | null
  expect?: string
  /** Plain-language reading of an advanced check (written or generated once). */
  explanation?: string
  message?: string
  name?: string
  rule_id?: string
  when?: string
}
/** The plain-language form of a check; compiled to CEL by the agents service. */
export interface CheckBuilder {
  params: Record<string, unknown>
  template: string
  v: 1
  scope?: { path: string; quantifier: Quantifier } | null
  when?: CheckCondition[]
}

export interface CheckCompileResult {
  issues: CheckIssue[]
  ok: boolean
  expect?: string
  summary?: string
  when?: null | string
}

export interface CheckCondition {
  field: string
  op: string
  value?: unknown
}

export interface CheckEvidenceRow {
  failing: boolean
  values: Array<{ error?: string | null; label: string; value: unknown }>
  where: string
}

export interface CheckField {
  array: boolean
  in_array: string | null
  label: string
  path: string
  relative: string
  type: string
  description?: string
  enum?: unknown[]
}

export interface CheckIssue {
  message: string
  path: string
}

export interface CheckMeasure {
  kind: 'count' | 'field' | 'number' | 'sum'
  array?: string
  field?: string
  value?: number
  where?: CheckCondition[]
}

export interface CheckOperator {
  id: string
  label: string
  needs_value: boolean
  list?: boolean
}

export interface CheckPlain {
  kind: 'advanced' | 'builder'
  source: 'builder' | 'saved' | 'shipped' | null
  text: string | null
}

export interface CheckSamples {
  runs: Array<{
    agent_version?: number
    id: string
    instance_id?: string | null
    outcome: string | null
    started_at: string | null
    status: string
  }>
  test_cases: Array<{
    has_output: boolean
    id: string
    name: string
    test_set: string
  }>
}

export interface CheckSaveResult {
  etag: string
  live: boolean
  outcome: 'draft' | 'published' | 'unchanged'
  needs?: string
  publish_blocked?: { issues: string[] }
  version?: { number: number }
}

export interface ChecksEditorData {
  checks: CheckView[]
  etag: string
  fields: CheckField[]
  operators: CheckOperator[]
  tables: string[]
  templates: CheckTemplate[]
}

export interface CheckTemplate {
  id: string
  params: CheckTemplateParam[]
  sentence: string
  title: string
  needs_when?: boolean
}

export interface CheckTemplateParam {
  name: string
  /** A `field` that picks a list of rows. */
  lists?: boolean
  type:
    | 'bool'
    | 'choice'
    | 'field'
    | 'list'
    | 'measure'
    | 'number'
    | 'table'
    | 'text'
  choices?: string[]
  default?: unknown
  kinds?: string[]
  optional?: boolean
}

export interface CheckTestResult {
  evidence: CheckEvidenceRow[]
  explanation: string
  outcome: 'errored' | 'failed' | 'passed' | 'skipped'
  passed: boolean
  valid: boolean
  issues?: CheckIssue[]
  sample?: { kind: string; name?: string; run_id?: string }
  sample_problem?: string
}

export interface CheckView extends Check {
  plain?: CheckPlain
}

export type Quantifier = 'any' | 'every'

export type Severity = 'error' | 'warn'

export class ChecksConflictError extends Error {
  constructor() {
    super('conflict')
    this.name = 'ChecksConflictError'
  }
}

export class ChecksValidationError extends Error {
  issues: CheckIssue[]
  constructor(issues: CheckIssue[]) {
    super('validation')
    this.name = 'ChecksValidationError'
    this.issues = issues
  }
}

const status = (e: unknown): number =>
  Number((e as { response?: { status?: number } })?.response?.status) || 0

/** The checks as sent to Save: the read-only reading is left out. */
export const toSaveChecks = (checks: CheckView[]): Check[] =>
  checks.map(({ plain: _plain, ...rest }) => rest)

export const agentChecksApi = {
  async compile(slug: string, builder: CheckBuilder) {
    const { data } = await axiosV6.post<CheckCompileResult>(
      url(slug, 'checks/compile'),
      { builder },
    )
    return data
  },

  async editor(slug: string) {
    const { data } = await axiosV6.get<ChecksEditorData>(
      url(slug, 'checks/editor'),
    )
    return data
  },

  async samples(slug: string) {
    const { data } = await axiosV6.get<CheckSamples>(
      url(slug, 'checks/samples'),
    )
    return data
  },

  async save(
    slug: string,
    etag: string,
    checks: CheckView[],
    note?: string,
  ): Promise<CheckSaveResult> {
    try {
      const { data } = await axiosV6.put<CheckSaveResult>(
        url(slug, 'sections/checks'),
        { etag, note: note || undefined, value: toSaveChecks(checks) },
      )
      return data
    } catch (error) {
      const s = status(error)
      if (s === 409 || s === 412) throw new ChecksConflictError()
      if (s === 400 || s === 422) {
        const raw = (
          error as { response?: { data?: { issues?: CheckIssue[] } } }
        ).response?.data?.issues
        throw new ChecksValidationError(
          (Array.isArray(raw) ? raw : []).map((i) => ({
            message: String(i.message ?? 'Not valid'),
            path: String(i.path ?? ''),
          })),
        )
      }
      throw error
    }
  },

  async test(
    slug: string,
    body: {
      check: Check
      output?: Record<string, unknown>
      run_id?: string
      test_case_id?: string
    },
  ) {
    const { data } = await axiosV6.post<CheckTestResult>(
      url(slug, 'checks/test'),
      body,
    )
    return data
  },
}
