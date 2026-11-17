import { axiosV6 } from '../axios'

/**
 * Form binding and mapping editor calls (Agent Builder P4-5,
 * contracts/agent-builder/dotnet-endpoints.md). Kept apart from agentBuilder.ts.
 */

const BASE = '/agent-builder'

export interface AgentOnlyField {
  description: string
  label: string
  path: string
  valueType: FormValueType
}

export interface FormSchema {
  agentFields: AgentOnlyField[]
  fields: FormSchemaField[]
  formId: string
}

export interface FormSchemaColumn {
  columnJsonId: string
  computed: boolean
  label: string
  /** list = choices typed in the form; external = filled by a catalog or API; none. */
  optionsSource: 'external' | 'list' | 'none'
  type: string
  valueType: FormValueType
  options?: string[] | null
}

export interface FormSchemaField {
  computed: boolean
  controlJsonId: string
  kind: 'field' | 'table'
  label: string
  optionsSource: 'external' | 'list' | 'none'
  required: boolean
  type: string
  valueType: FormValueType
  columns?: FormSchemaColumn[] | null
  options?: string[] | null
}

export type FormValueType =
  | 'choice'
  | 'date'
  | 'file'
  | 'multi_choice'
  | 'number'
  | 'other'
  | 'table'
  | 'text'
  | 'yes_no'

export interface MappingPreview {
  outputFromReview: boolean
  rows: MappingPreviewRow[]
  runId: string
  warnings: Array<{ message: string; path: string }>
}

export interface MappingPreviewRow {
  controlJsonId: string
  kind: string
  label: string
  path: string
  status: PreviewStatus
  columns?: string[] | null
  note?: string | null
  rows?: string[][] | null
  value?: string | null
  warning?: string | null
}

export interface PastRun {
  id: string
  instanceId?: string | null
  outcome?: string | null
  startedAt?: string | null
  status?: string | null
}

export type PreviewStatus =
  | 'calculated'
  | 'kept_protected'
  | 'no_value'
  | 'not_written'
  | 'unknown_control'
  | 'written'

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {}

export const agentMappingEditorApi = {
  async listRuns(agentSlug: string): Promise<PastRun[]> {
    const { data } = await axiosV6.get(`${BASE}/runs`, {
      params: { agentSlug, limit: 20 },
    })
    const list = rec(data).runs
    return Array.isArray(list)
      ? list.map((x) => {
          const r = rec(x)
          return {
            id: String(r.id ?? ''),
            instanceId: r.instanceId == null ? null : String(r.instanceId),
            outcome: r.outcome == null ? null : String(r.outcome),
            startedAt: r.startedAt == null ? null : String(r.startedAt),
            status: r.status == null ? null : String(r.status),
          }
        })
      : []
  },

  async preview(agentNode: unknown, runId: string): Promise<MappingPreview> {
    const { data } = await axiosV6.post(`${BASE}/mapping/preview`, {
      agentNode,
      runId,
    })
    const r = rec(data)
    return {
      outputFromReview: Boolean(r.outputFromReview),
      rows: Array.isArray(r.rows) ? (r.rows as MappingPreviewRow[]) : [],
      runId: String(r.runId ?? runId),
      warnings: Array.isArray(r.warnings)
        ? (r.warnings as MappingPreview['warnings'])
        : [],
    }
  },

  async getFormSchema(formId: string): Promise<FormSchema> {
    const { data } = await axiosV6.post(`${BASE}/mapping/form-schema`, {
      formId,
    })
    const r = rec(data)
    return {
      agentFields: Array.isArray(r.agentFields)
        ? (r.agentFields as AgentOnlyField[])
        : [],
      fields: Array.isArray(r.fields) ? (r.fields as FormSchemaField[]) : [],
      formId: String(r.formId ?? formId),
    }
  },

  /** The agent version's raw output schema (JSON schema), for nested paths. */
  async getOutputSchema(versionId: string): Promise<unknown> {
    const { data } = await axiosV6.get(
      `${BASE}/agent-versions/${versionId}/summary`,
    )
    const r = rec(data)
    const s = rec(r.summary ?? r)
    return s.output_schema ?? s.outputSchema ?? {}
  },
}
