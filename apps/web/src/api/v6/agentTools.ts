import { axiosV6 } from '../axios'

/**
 * Tools registry and formula tools of one agent (Phase 4, package P4-6a; contract
 * `contracts/agent-builder/tools-api.md`). Bodies are snake_case and kept exactly as the
 * agents service returns them. A formula tool is stored inside the agent version, so
 * saving makes a new version like the other sections.
 */

const BASE = '/agent-builder'
const url = (slug: string, rest: string) =>
  `${BASE}/agents/${encodeURIComponent(slug)}/draft/${rest}`

export interface BuiltinToolView {
  description: string
  enabled: boolean
  implemented: boolean
  kind: 'builtin'
  name: string
  required: boolean
}
export interface FormulaInput {
  name: string
  type: ValueType
  default?: boolean | number | string
  description?: string
  /** Allowed values (text or numbers); empty means any. */
  enum?: Array<number | string>
  required?: boolean
}

export interface FormulaOutput {
  expr: string
  name: string
  type: ValueType
  description?: string
}

export interface FormulaRule {
  id: string
  then: Record<string, string>
  description?: string
  /** CEL condition; empty means the rule always applies. */
  when?: string
}

export interface FormulaStep {
  id: string
  kind: StepKind
  description?: string
  expr?: string
  key?: string
  mode?: 'all' | 'first'
  rules?: FormulaRule[]
  table?: string
}

export interface FormulaTool {
  description: string
  inputs: FormulaInput[]
  name: string
  result: FormulaOutput[]
  steps: FormulaStep[]
  enabled?: boolean
}

export interface FormulaToolView extends FormulaTool {
  /** The agent must call this tool before it can finish. */
  required: boolean
}

export interface FunctionHelp {
  example: string
  help: string
  name: string
}

export interface OtherToolKind {
  help: string
  kind: string
  label: string
  status: 'coming_soon'
}

export type StepKind = 'calc' | 'lookup' | 'rules'

export interface TableHelp {
  columns: string[]
  key_columns: string[]
  name: string
}

export interface ToolIssue {
  message: string
  path: string
}

export interface ToolSaveResult {
  etag: string
  live: boolean
  outcome: 'draft' | 'published' | 'unchanged'
  needs?: string
  publish_blocked?: { issues: string[] }
  version?: { number: number }
}

export interface ToolsData {
  builtin: BuiltinToolView[]
  editor: ToolsEditorHelp
  etag: string
  formula: FormulaToolView[]
  other_kinds: OtherToolKind[]
}

export interface ToolsEditorHelp {
  functions: FunctionHelp[]
  limits: Record<string, number>
  refused_words: string[]
  rule_modes: string[]
  sandbox: string
  step_kinds: StepKind[]
  tables: TableHelp[]
  value_types: ValueType[]
}

export interface ToolTestResult {
  ran: boolean
  valid: boolean
  error?: null | string
  explanation?: string[]
  issues?: ToolIssue[]
  ms?: number
  ok?: boolean
  result?: Record<string, unknown> | null
  steps?: ToolTestStep[]
}

export interface ToolTestStep {
  id: string
  kind: StepKind
  summary?: string
  value?: unknown
}

export type ValueType = 'boolean' | 'integer' | 'number' | 'string'

export class ToolsConflictError extends Error {
  constructor() {
    super('conflict')
    this.name = 'ToolsConflictError'
  }
}

export class ToolsValidationError extends Error {
  issues: ToolIssue[]
  constructor(issues: ToolIssue[]) {
    super('validation')
    this.name = 'ToolsValidationError'
    this.issues = issues
  }
}

const status = (e: unknown): number =>
  Number((e as { response?: { status?: number } })?.response?.status) || 0

const asError = (error: unknown): Error => {
  const s = status(error)
  if (s === 409 || s === 412) return new ToolsConflictError()
  if (s === 400 || s === 422) {
    const raw = (error as { response?: { data?: { issues?: ToolIssue[] } } })
      .response?.data?.issues
    return new ToolsValidationError(
      (Array.isArray(raw) ? raw : []).map((i) => ({
        message: String(i.message ?? 'Not valid'),
        path: String(i.path ?? ''),
      })),
    )
  }
  return error as Error
}

/** The tool as sent: the read-only `required` flag is a separate field. */
export const toSaveTool = (
  tool: FormulaTool | FormulaToolView,
): FormulaTool => {
  const { required: _required, ...rest } = tool as FormulaToolView
  return rest
}

export const agentToolsApi = {
  async get(slug: string) {
    const { data } = await axiosV6.get<ToolsData>(url(slug, 'tools'))
    return data
  },

  async remove(slug: string, name: string, etag: string) {
    try {
      const { data } = await axiosV6.delete<ToolSaveResult>(
        url(slug, `tools/formula/${encodeURIComponent(name)}`),
        { headers: { 'If-Match': etag } },
      )
      return data
    } catch (error) {
      throw asError(error)
    }
  },

  async save(
    slug: string,
    originalName: string,
    etag: string,
    tool: FormulaTool,
    required: boolean,
    note?: string,
  ) {
    try {
      const { data } = await axiosV6.put<ToolSaveResult>(
        url(slug, `tools/formula/${encodeURIComponent(originalName)}`),
        { etag, note: note || undefined, required, tool: toSaveTool(tool) },
      )
      return data
    } catch (error) {
      throw asError(error)
    }
  },

  async test(
    slug: string,
    tool: FormulaTool,
    inputs?: Record<string, unknown>,
  ) {
    const { data } = await axiosV6.post<ToolTestResult>(
      url(slug, 'tools/formula/test'),
      { inputs, tool: toSaveTool(tool) },
    )
    return data
  },
}
