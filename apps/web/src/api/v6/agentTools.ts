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
  /** `available` kinds have their own add button; `coming_soon` ones are only listed. */
  status: 'available' | 'coming_soon'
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
  /** Agent tools (P4-6c). Absent on an older server. */
  agent?: AgentToolView[]
  /** Connected-system tools (QuickBooks, ...). Absent on an older server. */
  connected?: ConnectedTool[]
  /** Web-service tools (P4-6b). Absent on an older server. */
  http?: HttpToolView[]
  /** The tenant's switches for web-service tools. */
  settings?: ToolSettings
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
  agents?: AgentHelp[]
  auth_types?: HttpAuthType[]
  /** The account's connections of the systems below (connected-system tools). */
  connections?: ConnectionHelp[]
  connectors?: ConnectorHelp[]
  /** The agent's masters a connected-system tool can fill. */
  masters?: MasterHelp[]
  methods?: HttpMethod[]
  /** The systems a connected-system tool can read, and what each can do. */
  systems?: ConnectedSystemHelp[]
}

export interface ToolTestResult {
  ran: boolean
  valid: boolean
  /** Set when the call was not made on purpose, for example `live_test_disabled`. */
  blocked?: string
  child_status?: string
  error?: null | string
  explanation?: string[]
  issues?: ToolIssue[]
  live_test_enabled?: boolean
  ms?: number
  ok?: boolean
  /** What a web-service tool would send, or what an agent tool would hand over (never a secret). */
  preview?: ToolTestPreview
  result?: Record<string, unknown> | null
  status?: number
  steps?: ToolTestStep[]
  tokens?: { in: number; out: number }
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

export interface AgentHelp {
  name: string
  published: boolean
  slug: string
}
export interface AgentToolDef {
  agent: string
  description: string
  inputs: FormulaInput[]
  name: string
  enabled?: boolean
  input_map?: null | Record<string, string>
  label?: string
  max_calls?: number
  max_depth?: number
  pass_documents?: boolean
  return_fields?: null | string[]
  timeout_s?: number
}

export interface AgentToolView extends AgentToolDef {
  required: boolean
}

export interface ConnectorHelp {
  /** Names of the filled configuration fields (never a value). */
  fields: string[]
  name: string
  provider: string
}

export type ConnectorKind = 'agent' | 'http'

export interface HttpAuth {
  secret: SecretRef
  type: HttpAuthType
  name?: string
}

export type HttpAuthType = 'bearer' | 'header' | 'query'

// ------------------------------------------------------------------------------------------------ web services and agents
export type HttpMethod = 'GET' | 'PATCH' | 'POST' | 'PUT'

export interface HttpResultField {
  name: string
  path: string
  type: ValueType
  description?: string
  required?: boolean
}

export interface HttpTool {
  allowed_hosts: string[]
  description: string
  inputs: FormulaInput[]
  method: HttpMethod
  name: string
  result: HttpResultField[]
  url: string
  auth?: HttpAuth | null
  body?: unknown
  enabled?: boolean
  headers?: Record<string, string>
  label?: string
  max_calls?: number
  max_response_bytes?: number
  timeout_s?: number
}

export interface HttpToolView extends HttpTool {
  required: boolean
}

/** A saved secret by name: the connector and the field of its settings. The value never reaches the browser. */
export interface SecretRef {
  connector: string
  field: string
}

export interface ToolSettings {
  allow_insecure_http: boolean
  live_test_enabled: boolean
}

export interface ToolTestPreview {
  agent?: string
  body?: unknown
  error?: string
  headers?: Record<string, string>
  inputs?: Record<string, unknown>
  method?: string
  secret?: { connector: string; field: string; sent_as: string }
  url?: string
}

const kindUrl = (slug: string, kind: ConnectorKind, rest: string) =>
  url(slug, `tools/${kind}/${rest}`)

/** Web-service and agent tools: same ETag rules and error handling as the formula tools. */
export const connectorToolsApi = {
  async remove(slug: string, kind: ConnectorKind, name: string, etag: string) {
    try {
      const { data } = await axiosV6.delete<ToolSaveResult>(
        kindUrl(slug, kind, encodeURIComponent(name)),
        { headers: { 'If-Match': etag } },
      )
      return data
    } catch (error) {
      throw asError(error)
    }
  },

  async save(
    slug: string,
    kind: ConnectorKind,
    originalName: string,
    etag: string,
    tool: AgentToolDef | HttpTool,
    required: boolean,
    note?: string,
  ) {
    try {
      const { data } = await axiosV6.put<ToolSaveResult>(
        kindUrl(slug, kind, encodeURIComponent(originalName)),
        { etag, note: note || undefined, required, tool },
      )
      return data
    } catch (error) {
      throw asError(error)
    }
  },

  async test(
    slug: string,
    kind: ConnectorKind,
    tool: AgentToolDef | HttpTool,
    inputs?: Record<string, unknown>,
    go?: boolean,
  ) {
    const { data } = await axiosV6.post<ToolTestResult>(
      kindUrl(slug, kind, 'test'),
      {
        inputs,
        tool,
        ...(kind === 'http' ? { live: Boolean(go) } : { run: Boolean(go) }),
      },
    )
    return data
  },

  async updateSettings(slug: string, body: Partial<ToolSettings>) {
    const { data } = await axiosV6.put<ToolSettings>(
      url(slug, 'tools/settings'),
      body,
    )
    return data
  },

  async settings(slug: string) {
    const { data } = await axiosV6.get<ToolSettings>(
      url(slug, 'tools/settings'),
    )
    return data
  },
}

export interface ConnectedActionHelp {
  action: string
  entity: string
  key_fields: string[]
  label: string
  /** The masters this action can fill (Find purchase order: only `po_master`). Empty or missing: any master. */
  masters?: string[]
}

/** What the tester shows of a found record: the header fields a PO match reads and the number of lines. */
export type ConnectedRecord = Record<string, unknown> & { lines?: number }

export interface ConnectedSystemHelp {
  actions: ConnectedActionHelp[]
  code: string
  name: string
}

export interface ConnectedTestResult {
  valid: boolean
  error?: null | string
  explanation?: string[]
  found?: boolean
  issues?: ToolIssue[]
  ms?: number
  ok?: boolean
  ran?: boolean
  record?: ConnectedRecord | null
}

// ------------------------------------------------------------------------------------------------ connected systems
/**
 * A connected-system tool (contract `tools-api.md` section 8b): the agent reads one of its masters (`po_master`) live
 * from a connection of the account (QuickBooks: find a purchase order). Read only; it is not a function of the model,
 * so it is never "required".
 */
export interface ConnectedTool {
  action: string
  master: string
  name: string
  system: string
  connection_id?: null | string
  enabled?: boolean
  label?: string
}

/** One of the account's connections of a system: name and whether it is signed in (no settings or token). */
export interface ConnectionHelp {
  connected: boolean
  id: string
  name: string
  system: string
}

export interface MasterHelp {
  description: string
  name: string
}

const connectedUrl = (slug: string, rest: string) =>
  url(slug, `tools/connected/${rest}`)

/** Connected-system tools: same ETag rules and errors as the other kinds. */
export const connectedToolsApi = {
  async remove(slug: string, name: string, etag: string) {
    try {
      const { data } = await axiosV6.delete<ToolSaveResult>(
        connectedUrl(slug, encodeURIComponent(name)),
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
    tool: ConnectedTool,
  ) {
    try {
      const { data } = await axiosV6.put<ToolSaveResult>(
        connectedUrl(slug, encodeURIComponent(originalName)),
        { etag, tool },
      )
      return data
    } catch (error) {
      throw asError(error)
    }
  },

  /** Without `value` it only checks the tool; with a PO number it looks that PO up through the connection (read only). */
  async test(slug: string, tool: ConnectedTool, value?: string) {
    const { data } = await axiosV6.post<ConnectedTestResult>(
      connectedUrl(slug, 'test'),
      { tool, value: value || undefined },
    )
    return data
  },
}
