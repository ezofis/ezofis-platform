import { axiosV6 } from '../axios'
import { AgentConflictError } from './agentDraft'

/**
 * Knowledge, tables and rules of one agent (Phase 4, package P4-3). Answers keep the
 * contract's snake_case (contracts/agent-builder/data-api.md). Every Save writes a new
 * revision; the ETag (`r<n>`) of what was read goes back as `etag` (stale = conflict).
 */

const BASE = '/agent-builder'

export type Cell = boolean | null | number | string
export type ColumnType = 'money' | 'number' | 'text' | 'yes_no'
export interface DataColumn {
  name: string
  type: ColumnType
}

export interface DataIssue {
  message: string
  column?: string
  path?: string
  row?: number
}

export interface DataListItem {
  declared: boolean
  has_draft: boolean
  name: string
  revisions: number
  rows: number
  live_revision?: null | number
  /** The definition names it but it has no data yet (an imported agent): creating it with this name fills it. */
  missing?: boolean
  template?: null | string
  updated_at?: null | string
  updated_by?: null | string
}

export interface DataOverview {
  documents: DocumentItem[]
  rule_sets: DataListItem[]
  save: { evaluation_gate: boolean; mode: 'draft' | 'live' }
  tables: DataListItem[]
  templates: Array<{ description: string; id: string; title: string }>
}

export interface Diff {
  added: { items: Array<{ key: string }>; total: number }
  changed: boolean
  changed_rows: {
    items: Array<{
      changes: Array<{ after: Cell; before: Cell; column: string }>
      key: string
    }>
    total: number
  }
  from: RevisionView
  removed: { items: Array<{ key: string }>; total: number }
  summary: string
  to: RevisionView
  columns?: { added: string[]; removed: string[] }
}

export interface DocumentNotice {
  code: string
  message: string
  pages: number[]
}

/** What an agent can read (the API and the agents check the same list). */
export const DOCUMENT_TYPES =
  '.pdf,.docx,.xlsx,.xlsm,.csv,.tsv,.txt,.md,.markdown,.png,.jpg,.jpeg,.tif,.tiff'
export const DOCUMENT_MAX_BYTES = 50 * 1024 * 1024

export type UploadProblem =
  'busy' | 'failed' | 'name_exists' | 'too_large' | 'unsupported'

export class DocumentUploadError extends Error {
  problem: UploadProblem
  constructor(problem: UploadProblem) {
    super(problem)
    this.name = 'DocumentUploadError'
    this.problem = problem
  }
}

const uploadProblem = (error: unknown): UploadProblem => {
  const response = (
    error as {
      response?: {
        data?: { detail?: { error?: string }; error?: string }
        status?: number
      }
    }
  )?.response
  const code = response?.data?.detail?.error ?? response?.data?.error
  if (code === 'busy' || code === 'name_exists') return code
  if (response?.status === 413) return 'too_large'
  if (response?.status === 415 || code === 'invalid') return 'unsupported'
  return 'failed'
}

export interface DocumentItem {
  editable: boolean
  kind: string
  name: string
  newest: RevisionView
  revisions: number
  /** The agent's definition lists it, so the agent reads it. */
  declared?: boolean
  live?: null | RevisionView
  live_revision?: null | number
}

export interface RevisionView {
  chunks: number
  kind: string
  revision: number
  rows: number
  saved_at: null | string
  saved_by: null | string
  source: 'editor' | 'rollback' | 'upload'
  state: 'draft' | 'failed' | 'live' | 'older' | 'processing'
  warnings: number
  error?: null | string
  file?: null | string
  note?: null | string
  notices?: DocumentNotice[]
  rolled_back_from?: null | number
}

export type Row = Record<string, Cell>

export interface RuleRow {
  authority: string
  category: string
  id: string
  severity: Severity
  then: string
  when: string
  enabled?: boolean
  extra?: Record<string, unknown>
}

export interface RulesModel {
  etag: string
  has_draft: boolean
  name: string
  revision: number
  row_count: number
  rows: RuleRow[]
  uploaded: boolean
  uses: { declared: boolean; pinned_revision: null | number }
  active_revision?: null | number
}

export type Severity = 'block' | 'info' | 'review'

export interface TableModel {
  alias_columns: string[]
  columns: DataColumn[]
  etag: string
  has_draft: boolean
  key_columns: string[]
  name: string
  revision: number
  row_count: number
  rows: Row[]
  uses: { declared: boolean; pinned_revision: null | number }
  active_revision?: null | number
  labels?: Record<string, string> | null
  summaries?: string[]
  template?: null | string
}

export interface VariantForm {
  action: 'add' | 'manual' | 'replace'
  add_category: string
  add_codes: string[]
  applies_when: {
    facts_false: string[]
    facts_true: string[]
    has_categories: string[]
    missing_categories: string[]
  }
  built_from: { category: string; code_pattern: string }
  key: string
  never_use: { pattern: string; reason: string }
  no_option_text: string
  note: string
  order: number | string
  place: string
  quantity_multiplier: number | string
  remove_category: string
  rule_ids: string[]
  title: string
  variant: number | string
}

export interface VariantPreview {
  form: VariantForm
  ok: boolean
  problems: string[]
  row: Record<string, string>
  summary: string
}

export interface VariantTestResult {
  added: Array<{ code: string; qty: number }>
  applied: Array<{ key: string; rule_ids: string[]; title?: string }>
  lines: Array<{
    code: string
    description?: string
    qty: number
    unit_price: number
  }>
  reason: string
  removed: Array<{ code: string; qty: number }>
  rule_ids: string[]
  skipped_readable: Array<{ key: string; title?: null | string; why: string }>
  status: 'generated' | 'no_valid_option'
  subtotal_delta: number
  unused_facts: string[]
}

export interface WriteResult<T> {
  etag: string
  live: boolean
  outcome: 'draft' | 'published' | 'unchanged'
  revision: number
  data?: T
  needs?: string
  rules?: RulesModel
  table?: TableModel
}

export class AgentDataIssues extends Error {
  issues: DataIssue[]
  constructor(issues: DataIssue[]) {
    super('invalid')
    this.name = 'AgentDataIssues'
    this.issues = issues
  }
}

const enc = encodeURIComponent
const dataUrl = (slug: string, rest: string) =>
  `${BASE}/agents/${enc(slug)}/data/${rest}`

const asIssues = (error: unknown): DataIssue[] => {
  const detail = (error as { response?: { data?: { detail?: unknown } } })
    ?.response?.data
  const body = (detail?.detail ?? detail) as { issues?: unknown } | undefined
  const raw = Array.isArray(body?.issues) ? body.issues : []
  return raw.map((i) => {
    const o = (i ?? {}) as Record<string, unknown>
    return {
      column: typeof o.column === 'string' ? o.column : undefined,
      message: typeof o.message === 'string' ? o.message : 'Not valid',
      path: typeof o.path === 'string' ? o.path : undefined,
      row: typeof o.row === 'number' ? o.row : undefined,
    }
  })
}

type Coll = 'rules' | 'tables'

async function call<T>(run: () => Promise<{ data: T }>): Promise<T> {
  try {
    return (await run()).data
  } catch (error) {
    const status =
      Number((error as { response?: { status?: number } })?.response?.status) ||
      0
    if (status === 409) throw new AgentConflictError()
    if (status === 422) {
      const issues = asIssues(error)
      if (issues.length) throw new AgentDataIssues(issues)
      const data = (error as { response?: { data?: { detail?: unknown } } })
        .response?.data
      const d = (data?.detail ?? data) as { detail?: string } | undefined
      throw new AgentDataIssues([{ message: d?.detail || 'Not valid' }])
    }
    throw error
  }
}

export const agentDataApi = {
  createRules: (
    slug: string,
    body: { name: string; note?: string; rows?: RuleRow[] },
  ) =>
    call<WriteResult<RulesModel>>(() =>
      axiosV6.post(dataUrl(slug, 'rules'), body),
    ),

  createTable: (
    slug: string,
    body: {
      columns?: DataColumn[]
      key_columns?: string[]
      name: string
      note?: string
      rows?: Row[]
      template?: string
      text?: string
    },
  ) =>
    call<WriteResult<TableModel>>(() =>
      axiosV6.post(dataUrl(slug, 'tables'), body),
    ),

  deleteRules: (slug: string, name: string, etag: string) =>
    call<{ removed: boolean }>(() =>
      axiosV6.delete(dataUrl(slug, `rules/${enc(name)}`), {
        headers: { 'If-Match': etag },
      }),
    ),

  deleteTable: (slug: string, name: string, etag: string) =>
    call<{ removed: boolean }>(() =>
      axiosV6.delete(dataUrl(slug, `tables/${enc(name)}`), {
        headers: { 'If-Match': etag },
      }),
    ),

  diff: (slug: string, coll: Coll, name: string, from: number, to: number) =>
    call<Diff>(() =>
      axiosV6.get(dataUrl(slug, `${coll}/${enc(name)}/diff`), {
        params: { from, to },
      }),
    ),

  documentChunks: (slug: string, name: string, revision: number) =>
    call<{ chunks: Array<{ seq: number; text: string }>; total: number }>(() =>
      axiosV6.get(
        dataUrl(slug, `documents/${enc(name)}/revisions/${revision}/chunks`),
      ),
    ),

  history: (slug: string, coll: Coll, name: string) =>
    call<{ etag: string; name: string; revisions: RevisionView[] }>(() =>
      axiosV6.get(dataUrl(slug, `${coll}/${enc(name)}/history`)),
    ),

  // The step's Tools tab asks for the overview three times at once (Knowledge, Tables, the masters list). Without
  // skipCancellation the shared "cancel the earlier identical request" rule aborts one of them, and Knowledge shows
  // "The knowledge could not be loaded".
  overview: (slug: string) =>
    call<DataOverview>(() =>
      axiosV6.get(dataUrl(slug, 'overview'), { skipCancellation: true }),
    ),

  publish: (slug: string, coll: Coll, name: string, revision: number) =>
    call<WriteResult<unknown>>(() =>
      axiosV6.post(dataUrl(slug, `${coll}/${enc(name)}/publish`), { revision }),
    ),

  publishDocument: (slug: string, name: string, revision: number) =>
    call<{ live: boolean }>(() =>
      axiosV6.post(dataUrl(slug, `documents/${enc(name)}/publish`), {
        revision,
      }),
    ),

  removeDocument: (slug: string, name: string) =>
    call<{ removed: boolean }>(() =>
      axiosV6.delete(dataUrl(slug, `documents/${enc(name)}`)),
    ),

  rollback: (
    slug: string,
    coll: Coll,
    name: string,
    revision: number,
    etag: string,
  ) =>
    call<WriteResult<unknown>>(() =>
      axiosV6.post(dataUrl(slug, `${coll}/${enc(name)}/rollback`), {
        etag,
        revision,
      }),
    ),

  saveRules: (
    slug: string,
    name: string,
    etag: string,
    rows: RuleRow[],
    note?: string,
  ) =>
    call<WriteResult<RulesModel>>(() =>
      axiosV6.put(dataUrl(slug, `rules/${enc(name)}`), { etag, note, rows }),
    ),

  saveTable: (
    slug: string,
    name: string,
    etag: string,
    body: {
      alias_columns?: string[]
      columns: DataColumn[]
      key_columns: string[]
      note?: string
      rows: Row[]
    },
  ) =>
    call<WriteResult<TableModel>>(() =>
      axiosV6.put(dataUrl(slug, `tables/${enc(name)}`), { ...body, etag }),
    ),

  searchRows: (slug: string, name: string, q: string) =>
    call<{ rows: Row[]; total: number }>(() =>
      axiosV6.get(dataUrl(slug, `tables/${enc(name)}/rows`), {
        params: { limit: 30, q: q || undefined },
      }),
    ),

  /** Answers as soon as the file is stored; the overview shows when it was read. */
  uploadDocument: async (slug: string, file: File) => {
    if (file.size > DOCUMENT_MAX_BYTES)
      throw new DocumentUploadError('too_large')
    const form = new FormData()
    form.append('file', file)
    try {
      await axiosV6.post(dataUrl(slug, 'documents'), form, {
        headers: { 'Content-Type': 'multipart/form-data' },
      })
    } catch (error) {
      throw new DocumentUploadError(uploadProblem(error))
    }
  },

  variantPreview: (slug: string, form: VariantForm) =>
    call<VariantPreview>(() =>
      axiosV6.post(dataUrl(slug, 'variant-rules/preview'), { form }),
    ),

  variantRowPreview: (slug: string, row: Record<string, string>) =>
    call<VariantPreview>(() =>
      axiosV6.post(dataUrl(slug, 'variant-rules/preview'), { row }),
    ),

  variantTest: (
    slug: string,
    body: {
      facts: Record<string, boolean>
      lines_text: string
      price_table: string
      rows?: Array<Record<string, Cell>>
      table?: string
      variant: number
    },
  ) =>
    call<VariantTestResult>(() =>
      axiosV6.post(dataUrl(slug, 'variant-rules/test'), body),
    ),

  getRules: (slug: string, name: string) =>
    call<RulesModel>(() => axiosV6.get(dataUrl(slug, `rules/${enc(name)}`))),

  getTable: (slug: string, name: string) =>
    call<TableModel>(() => axiosV6.get(dataUrl(slug, `tables/${enc(name)}`))),
}
