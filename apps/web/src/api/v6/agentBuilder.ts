import { axiosV6 } from '../axios'

/**
 * Agent Builder calls the web editor needs (contract 4.3,
 * contracts/agent-builder/dotnet-endpoints.md). The browser only talks to the
 * .NET API; the API forwards to the agents service. Bodies are camelCase,
 * except agents-service bodies that are passed through (`summary`, `record`).
 * The normalisers below accept both casings so the editor also works against
 * the fake agents server fixtures.
 */

const BASE = '/agent-builder'

export type AgentBuilderAction =
  'approve' | 'create' | 'delete' | 'edit' | 'export' | 'manage' | 'view'

export interface AgentBuilderStatus {
  enabled: boolean
  features: { agentNode: boolean; rerun: boolean; testRun: boolean }
  permissions: string[]
  tenantAllowed: boolean
}

export interface AgentListItem {
  currentVersion: number | null
  currentVersionId: string | null
  description: string
  icon: string
  kind: string
  name: string
  slug: string
  status: string
  tabTitle: string
  /** Released by EZOFIS into this tenant: read-only, its instructions are not readable here. */
  managed?: boolean
}

export interface AgentMappingIssue {
  code: string
  message: string
  path: string
  severity: 'error' | 'warning'
}

export interface AgentMappingSuggestion {
  mapping: unknown[]
  unmappedControls: Array<{
    controlJsonId: string
    label: string
    required: boolean
  }>
  unmappedOutputPaths: string[]
}

export interface AgentOutcomeOption {
  /** Routing outcome name, for example QUALIFY. */
  outcome: string
  /** The agent output value that produces it, for example qualify. */
  value?: string
}

export interface AgentOutputProperty {
  kind: 'array' | 'boolean' | 'number' | 'object' | 'string'
  label: string
  /** Dotted path in the run output. */
  path: string
  /** Columns when the property is an array of objects. */
  columns?: Array<{ label: string; path: string }>
}

export interface AgentRunView {
  record: Record<string, unknown> | null
  run: Record<string, unknown> | null
  trace?: unknown
}

export interface AgentTestRunRequest {
  agentSlug: string
  source:
    | { blobPaths: string[]; kind: 'sample_files' }
    | { instanceId: string; kind: 'ticket_readonly'; workflowId: string }
  fields?: Record<string, string>
  overrides?: {
    nodeNote?: string
    /** Only 'off' is sent: the agents service reads images and scanned PDFs with OCR by default. */
    ocr?: 'off'
    validatorSeverity?: Record<string, 'error' | 'warn'>
  }
  versionId?: string
}

export interface AgentTestRunStarted {
  runId: string
  status: string
  agent?: string
  location?: string
  version?: number
}

export interface AgentValidatorInfo {
  id: string
  message: string
  severity: 'error' | 'warn'
  appliesTo?: string
}

export interface AgentVersionItem {
  id: string
  number: number
  state: string
  note?: string
  publishedAt?: string
}

export interface AgentVersionSummary {
  agent: string
  inputs: { acceptsFiles: boolean; documents: boolean; fields: string[] }
  name: string
  number: number
  outcomes: AgentOutcomeOption[]
  /** Flattened top-level properties of the output schema (scalars and tables). */
  properties: AgentOutputProperty[]
  validators: AgentValidatorInfo[]
  versionId: string
  /** Set when the agent's answer has an AP-shaped result (`ap_result`, AP Invoice): the step can feed the AP screens. */
  apResultPath?: string
  display?: Record<string, unknown>
  routingField?: string
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

/** First defined value among camelCase and snake_case spellings. */
const pick = (obj: Record<string, unknown>, ...keys: string[]): unknown => {
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null) return obj[key]
  }
  return undefined
}

const asString = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : value == null ? fallback : String(value)

export const normalizeStatus = (raw: unknown): AgentBuilderStatus => {
  const r = asRecord(raw)
  const f = asRecord(r.features)
  return {
    enabled: Boolean(r.enabled),
    features: {
      agentNode: f.agentNode !== false,
      rerun: f.rerun !== false,
      testRun: f.testRun !== false,
    },
    permissions: Array.isArray(r.permissions) ? r.permissions.map(String) : [],
    tenantAllowed: r.tenantAllowed !== false,
  }
}

/** The Agent node is offered only when the flag, the tenant and `view` allow it. */
export const isAgentNodeAvailable = (status?: AgentBuilderStatus | null) =>
  Boolean(
    status &&
    status.enabled &&
    status.tenantAllowed &&
    status.features.agentNode &&
    status.permissions.includes('view'),
  )

export const normalizeAgentList = (raw: unknown): AgentListItem[] => {
  const list = asRecord(raw).agents
  if (!Array.isArray(list)) return []
  return list.map((entry) => {
    const a = asRecord(entry)
    const display = asRecord(a.display)
    const version = pick(a, 'currentVersion', 'current_version')
    return {
      currentVersion: typeof version === 'number' ? version : null,
      currentVersionId:
        (pick(a, 'currentVersionId', 'current_version_id') as string) ?? null,
      description: asString(a.description),
      icon: asString(a.icon),
      kind: asString(a.kind),
      managed: a.managed === true,
      name: asString(a.name, asString(a.slug)),
      slug: asString(a.slug),
      status: asString(a.status),
      tabTitle: asString(pick(display, 'tabTitle', 'tab_title')),
    }
  })
}

export const normalizeVersions = (raw: unknown): AgentVersionItem[] => {
  const list = asRecord(raw).versions
  if (!Array.isArray(list)) return []
  return list.map((entry) => {
    const v = asRecord(entry)
    return {
      id: asString(v.id),
      note: asString(v.note) || undefined,
      number: Number(v.number) || 0,
      publishedAt:
        asString(pick(v, 'publishedAt', 'published_at')) || undefined,
      state: asString(v.state),
    }
  })
}

type SchemaNode = Record<string, unknown>

const schemaKind = (schema: SchemaNode): AgentOutputProperty['kind'] => {
  const type = Array.isArray(schema.type)
    ? schema.type.find((t) => t !== 'null')
    : schema.type
  if (type === 'array') return 'array'
  if (type === 'object') return 'object'
  if (type === 'number' || type === 'integer') return 'number'
  if (type === 'boolean') return 'boolean'
  return 'string'
}

const humanise = (key: string) => {
  const text = key.replace(/[_-]+/g, ' ').trim()
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : key
}

const labelOf = (schema: SchemaNode, key: string) => {
  const display = asRecord(schema['x-display'])
  return asString(display.label) || humanise(key)
}

/** Top-level scalar properties and array-of-object tables, in x-display order. */
export const flattenOutputSchema = (schema: unknown): AgentOutputProperty[] => {
  const props = asRecord(asRecord(schema).properties)
  const rows = Object.entries(props).map(([key, value], index) => {
    const node = asRecord(value)
    // An array of strings (flags, rule_ids) is a LIST FIELD: it is written into one text control (the API joins it), not into a form
    // table. Only an array of objects is a table. Treating both as tables left such rows showing "Missing control" in the editor.
    const rawKind = schemaKind(node)
    const kind =
      rawKind === 'array' && schemaKind(asRecord(node.items)) !== 'object'
        ? 'string'
        : rawKind
    const order = Number(asRecord(node['x-display']).order)
    const property: AgentOutputProperty = {
      kind,
      label: labelOf(node, key),
      path: key,
    }
    if (kind === 'array') {
      const items = asRecord(node.items)
      const itemProps = asRecord(items.properties)
      const columns = Object.entries(itemProps)
        .filter(([, v]) => schemaKind(asRecord(v)) !== 'object')
        .map(([k, v]) => ({ label: labelOf(asRecord(v), k), path: k }))
      if (columns.length > 0) property.columns = columns
    }
    return { index, order: Number.isFinite(order) ? order : 1000, property }
  })
  rows.sort((a, b) => a.order - b.order || a.index - b.index)
  return rows.map((row) => row.property)
}

export const normalizeSummary = (raw: unknown): AgentVersionSummary => {
  const outer = asRecord(raw)
  const s = asRecord(outer.summary ?? raw)
  const routing = asRecord(s.routing)
  const inputs = asRecord(s.inputs)
  const outcomes = Array.isArray(routing.outcomes)
    ? routing.outcomes.map((entry) => {
        const o = asRecord(entry)
        return {
          outcome: asString(o.outcome),
          value: o.value === undefined ? undefined : asString(o.value),
        }
      })
    : []
  const validators = Array.isArray(s.validators)
    ? s.validators.map((entry) => {
        const v = asRecord(entry)
        return {
          appliesTo: asString(pick(v, 'appliesTo', 'applies_to')) || undefined,
          id: asString(v.id),
          message: asString(v.message),
          severity: (v.severity === 'warn' ? 'warn' : 'error') as
            'error' | 'warn',
        }
      })
    : []
  return {
    agent: asString(s.agent),
    apResultPath: asRecord(
      asRecord(pick(s, 'outputSchema', 'output_schema')).properties,
    ).ap_result
      ? 'ap_result'
      : undefined,
    display: asRecord(s.display),
    inputs: {
      acceptsFiles: Boolean(pick(inputs, 'acceptsFiles', 'accepts_files')),
      documents: Boolean(inputs.documents),
      fields: Array.isArray(inputs.fields) ? inputs.fields.map(String) : [],
    },
    name: asString(s.name),
    number: Number(s.number) || 0,
    outcomes,
    properties: flattenOutputSchema(pick(s, 'outputSchema', 'output_schema')),
    routingField: asString(routing.field) || undefined,
    validators,
    versionId: asString(pick(s, 'versionId', 'version_id')),
  }
}

export const agentBuilderApi = {
  async listAgents(): Promise<AgentListItem[]> {
    const { data } = await axiosV6.get(`${BASE}/agents`, {
      params: { status: 'published' },
    })
    return normalizeAgentList(data)
  },

  async listVersions(slug: string): Promise<AgentVersionItem[]> {
    const { data } = await axiosV6.get(
      `${BASE}/agents/${encodeURIComponent(slug)}/versions`,
    )
    return normalizeVersions(data)
  },

  async startTestRun(body: AgentTestRunRequest): Promise<AgentTestRunStarted> {
    const { data } = await axiosV6.post(`${BASE}/test-runs`, body)
    const r = asRecord(data)
    return {
      agent: asString(r.agent) || undefined,
      location: asString(r.location) || undefined,
      runId: asString(r.runId),
      status: asString(r.status),
      version: typeof r.version === 'number' ? r.version : undefined,
    }
  },

  async suggestMapping(body: {
    agentSlug: string
    formId: string
    versionId?: string
  }): Promise<AgentMappingSuggestion> {
    const { data } = await axiosV6.post(`${BASE}/mapping/suggest`, body)
    const r = asRecord(data)
    return {
      mapping: Array.isArray(r.mapping) ? r.mapping : [],
      unmappedControls: Array.isArray(r.unmappedControls)
        ? (r.unmappedControls as AgentMappingSuggestion['unmappedControls'])
        : [],
      unmappedOutputPaths: Array.isArray(r.unmappedOutputPaths)
        ? r.unmappedOutputPaths.map(String)
        : [],
    }
  },

  async uploadTestFiles(files: File[]) {
    const form = new FormData()
    files.forEach((file) => form.append('files', file))
    const { data } = await axiosV6.post(`${BASE}/test-files`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    const list = asRecord(data).files
    return (Array.isArray(list) ? list : []).map((entry) => {
      const f = asRecord(entry)
      return {
        blobPath: asString(f.blobPath),
        name: asString(f.name),
        size: Number(f.size) || 0,
      }
    })
  },

  async validateMapping(agentNode: unknown): Promise<AgentMappingIssue[]> {
    const { data } = await axiosV6.post(`${BASE}/mapping/validate`, {
      agentNode,
    })
    const issues = asRecord(data).issues
    return Array.isArray(issues) ? (issues as AgentMappingIssue[]) : []
  },

  async getRun(id: string, detail: 'full' | 'summary' = 'summary') {
    const { data } = await axiosV6.get(`${BASE}/runs/${id}`, {
      params: { detail },
    })
    const r = asRecord(data)
    return {
      record: (r.record as Record<string, unknown>) ?? null,
      run: (r.run as Record<string, unknown>) ?? null,
      trace: r.trace,
    } satisfies AgentRunView
  },

  async getStatus(): Promise<AgentBuilderStatus> {
    const { data } = await axiosV6.get(`${BASE}/status`)
    return normalizeStatus(data)
  },

  async getVersionSummary(versionId: string): Promise<AgentVersionSummary> {
    const { data } = await axiosV6.get(
      `${BASE}/agent-versions/${versionId}/summary`,
    )
    return normalizeSummary(data)
  },
}
