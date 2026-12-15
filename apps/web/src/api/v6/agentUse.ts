import { axiosV6 } from '../axios'

/**
 * Use-it API of the Agents module (contracts/agent-builder/use-api.md): start
 * a new workflow with a published agent, add the agent to an existing
 * workflow, and list where it is used. The server builds, checks and saves
 * the workflow; this file only calls the routes and reshapes the camelCase
 * answers. Every error carries the server's own plain sentence.
 */

const BASE = '/agent-builder'

// ------------------------------------------------------------------ types

export interface UseAttachBody {
  afterStepId: string
  workflowId: string
  confirmLive?: boolean
  ruleId?: string
  stepName?: string
}

export interface UseAttachResult {
  editorUrl: string
  inputs: UseMappingRow[]
  live: boolean
  notes: string[]
  outputs: UseMappingRow[]
  stepId: string
  stepName: string
  /** Declared inputs nothing was found for, each with a plain sentence. */
  unmapped: { input: string; message: string }[]
  workflowId: string
  workflowName: string
}

export type UseErrorCode =
  | 'agent_builder_disabled'
  | 'agent_not_published'
  | 'forbidden'
  | 'invalid'
  | 'not_found'
  | 'step_not_found'
  | 'unknown'
  | 'workflow_forbidden'
  | 'workflow_is_live'
  | 'workflow_name_taken'
  | 'workflow_not_found'
  | 'workflows_unavailable'

export interface UseMappingRow {
  /** Plain name of the form field or source. */
  label: string
  /** Agent input name, or the output path for an output row. */
  name: string
  /** `form.<control>`, `attachments`, `ticket.*` (inputs) or the control id (outputs). */
  target: string
}

export interface UseNewWorkflowResult {
  agentStepId: string
  editorUrl: string
  formName: string
  inputs: UseMappingRow[]
  notes: string[]
  outputs: UseMappingRow[]
  published: boolean
  steps: UseStep[]
  workflowId: string
  workflowName: string
}

/** A way out of a step, offered when the step has several (422 choose a rule). */
export interface UseRuleChoice {
  action: string
  id: string
  toStepName: string
}

export interface UseStep {
  id: string
  kind: string
  name: string
}

export interface WhereUsed {
  /** Number of workflows. */
  count: number
  steps: WhereUsedRow[]
  truncated: boolean
}

export interface WhereUsedRow {
  copySlug: null | string
  pinnedVersion: null | number
  /** `shared`: the agent everyone shares; `own_copy`: this workflow's own copy. */
  scope: 'own_copy' | 'shared'
  stepId: string
  stepName: string
  versionPolicy: 'latest' | 'pinned'
  workflowId: string
  workflowLive: boolean
  workflowName: string
  /** Conversational form rows only: the form the workflow starts with. */
  formId?: null | string
}

export class UseError extends Error {
  constructor(
    public code: UseErrorCode,
    public status: number,
    /** The server's plain sentence(s); empty when it sent none. */
    public detail: string,
    public issues: { message: string; path: string }[] = [],
    public rules: UseRuleChoice[] = [],
  ) {
    super(detail || code)
    this.name = 'UseError'
  }
}

// ------------------------------------------------------------------ helpers

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const strings = (v: unknown) => list(v).map(str).filter(Boolean)
const num = (v: unknown): null | number =>
  typeof v === 'number' && Number.isFinite(v) ? v : null

const KNOWN: UseErrorCode[] = [
  'agent_builder_disabled',
  'agent_not_published',
  'forbidden',
  'invalid',
  'not_found',
  'step_not_found',
  'workflow_forbidden',
  'workflow_is_live',
  'workflow_name_taken',
  'workflow_not_found',
  'workflows_unavailable',
]

export const toUseError = (e: unknown): UseError => {
  if (e instanceof UseError) return e
  const response = rec(rec(e).response)
  const status = Number(response.status) || 0
  const data = rec(response.data)
  const raw = str(data.error)
  const code: UseErrorCode = KNOWN.includes(raw as UseErrorCode)
    ? (raw as UseErrorCode)
    : status === 403
      ? 'forbidden'
      : 'unknown'
  const issues = list(data.issues).map((i) => ({
    message: str(rec(i).message),
    path: str(rec(i).path),
  }))
  const rules = list(data.rules).map((r) => {
    const x = rec(r)
    return {
      action: str(x.action),
      id: str(x.id),
      toStepName: str(x.toStepName) || str(x.toStepId),
    }
  })
  return new UseError(code, status, str(data.message), issues, rules)
}

const call = async <T>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn()
  } catch (e) {
    throw toUseError(e)
  }
}

const inputRows = (v: unknown): UseMappingRow[] =>
  list(v).map((r) => {
    const x = rec(r)
    return {
      label: str(x.label) || str(x.input),
      name: str(x.input),
      target: str(x.source),
    }
  })

const outputRows = (v: unknown): UseMappingRow[] =>
  list(v).map((r) => {
    const x = rec(r)
    return {
      label: str(x.label) || str(x.controlJsonId),
      name: str(x.path),
      target: str(x.controlJsonId),
    }
  })

export const normalizeNewWorkflow = (raw: unknown): UseNewWorkflowResult => {
  const r = rec(raw)
  return {
    agentStepId: str(r.agentStepId),
    editorUrl: str(r.editorUrl),
    formName: str(r.formName),
    inputs: inputRows(r.inputs),
    notes: strings(r.notes),
    outputs: outputRows(r.outputs),
    published: r.published === true,
    steps: list(r.steps).map((s) => {
      const x = rec(s)
      return { id: str(x.id), kind: str(x.kind), name: str(x.name) }
    }),
    workflowId: str(r.workflowId),
    workflowName: str(r.workflowName),
  }
}

export const normalizeAttach = (raw: unknown): UseAttachResult => {
  const r = rec(raw)
  return {
    editorUrl: str(r.editorUrl),
    inputs: inputRows(r.inputs),
    live: r.live === true,
    notes: strings(r.notes),
    outputs: outputRows(r.outputs),
    stepId: str(r.stepId),
    stepName: str(r.stepName),
    unmapped: list(r.unmappedInputs).map((u) => ({
      input: str(rec(u).input),
      message: str(rec(u).message),
    })),
    workflowId: str(r.workflowId),
    workflowName: str(r.workflowName),
  }
}

export const normalizeWhereUsed = (raw: unknown): WhereUsed => {
  const r = rec(raw)
  return {
    count: num(r.count) ?? 0,
    steps: list(r.steps).map((s) => {
      const x = rec(s)
      return {
        copySlug: str(x.copySlug) || null,
        formId: str(x.formId) || null,
        pinnedVersion: num(x.pinnedVersion),
        scope: x.scope === 'own_copy' ? 'own_copy' : 'shared',
        stepId: str(x.stepId),
        stepName: str(x.stepName) || str(x.stepId),
        versionPolicy: x.versionPolicy === 'pinned' ? 'pinned' : 'latest',
        workflowId: str(x.workflowId),
        workflowLive: x.workflowLive === true,
        workflowName: str(x.workflowName),
      }
    }),
    truncated: r.truncated === true,
  }
}

const agentPath = (slug: string) =>
  `${BASE}/agents/${encodeURIComponent(slug)}/use`

// ------------------------------------------------------------------ calls

export const agentUseApi = {
  /** Put the agent on the way out of a step of an existing workflow. */
  attach: (slug: string, body: UseAttachBody) =>
    call(async () => {
      const { data } = await axiosV6.post(`${agentPath(slug)}/attach`, body)
      return normalizeAttach(data)
    }),

  /** Make a draft workflow: start form, this agent, a person's review, end. */
  newWorkflow: (slug: string, name?: string) =>
    call(async () => {
      const body = name?.trim() ? { name: name.trim() } : {}
      const { data } = await axiosV6.post(
        `${agentPath(slug)}/new-workflow`,
        body,
      )
      return normalizeNewWorkflow(data)
    }),

  /** One row per agent step that runs this agent or a workflow's own copy of it. */
  whereUsed: (slug: string) =>
    call(async () => {
      const { data } = await axiosV6.get(`${agentPath(slug)}/where-used`)
      return normalizeWhereUsed(data)
    }),
}

export const agentUseKeys = {
  whereUsed: (slug: string) =>
    ['agent-builder', 'use', slug, 'where-used'] as const,
}
