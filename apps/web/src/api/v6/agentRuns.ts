import authUserStore from '../../stores/authUserStore'
// Ticket-side Agent Builder calls (P2-G): run records of a ticket, the output
// schema used to lay them out, the caller's actions, and re-run. The editor
// side (agent picker, test runs) lives in its own file, not here.
import { axiosV6 } from '../axios'

export type AgentBuilderStatus = {
  enabled: boolean
  permissions: string[]
  tenantAllowed: boolean
}

export type AgentChip = { label: string; tone: AgentTone }

/** Progress of the RUNNING run of one Agent node (GET …/agent-runs/live). */
export type AgentLiveRun = {
  runId: string
  startedAt?: string | null
  status: string
  steps: AgentLiveStep[]
}

/** One line of a running Agent step's progress (a finished step with its duration, or the one in progress: kind 'current'). */
export type AgentLiveStep = {
  at?: string | null
  kind: string
  label: string
  ms?: number | null
}

export type AgentRerunResponse = {
  attempt: number
  moved: boolean
  outcome?: string | null
  /** The new run's envelope (its `error` says why a failed run failed). */
  run?: { error?: string | null }
  runId: string
  status: string
}

export type AgentRunEnvelope = {
  agent: string
  agent_version: number
  correlation_id?: string
  display?: {
    chip?: AgentChip | null
    currency?: string | null
    headline_amount?: number | null
    insight?: string | null
    party?: string | null
    project?: string | null
    reference_no?: string | null
    score?: number | null
    summary?: string | null
    tab_title?: string | null
  } | null
  error: string | null
  insight?: string | null
  model_params?: Record<string, unknown>
  model_ref?: string
  outcome: string | null
  output: Record<string, unknown> | null
  review: {
    errors?: Array<{ id?: string; message?: string; path?: string }>
    reason?: string
    repairs?: number
  } | null
  /** Only a Tenant Admin or EZOFIS staff receive the run id, model, usage and correlation id: the API removes them for everyone else. */
  run_id?: string
  status: AgentRunStatus
  summary?: string | null
  usage?: {
    latency_ms?: number
    tokens_in?: number
    tokens_out?: number
    tool_calls?: number
  }
  warnings: AgentRunWarning[]
}

/** One step of a run as a plain sentence, written by the platform (the same for every user). */
export type AgentRunNarrativeLine = {
  kind: string
  seq?: null | number
  text: string
  tone: 'neutral' | 'success' | 'warning'
}

export type AgentRunStatus =
  'failed' | 'queued' | 'review' | 'running' | 'succeeded'

export type AgentRunWarning = {
  level?: string
  msg?: string
  path?: string
  rule?: string
}

export type AgentTone = 'danger' | 'info' | 'neutral' | 'success' | 'warning'

export type AgentVersionSummary = {
  agent: string
  display?: Record<string, unknown>
  name?: string
  number?: number
  output_schema?: Record<string, unknown>
  version_id?: string
}

export type InstanceAgentRun = {
  activityId: string
  attempt: number
  createdAt: string
  /** The run's steps in plain language; absent when the run record could not be read. */
  narrative?: AgentRunNarrativeLine[] | null
  nodeName: string
  run: AgentRunEnvelope
  /** Id of the agent version the run used; lets the view skip the version lookup. */
  versionId?: string | null
}

const tenantHeaders = () => {
  const store = authUserStore.getState()
  const tenantId =
    store.session?.tenantId ||
    (store.identity as { tenantId?: string } | null)?.tenantId ||
    ''
  return { 'X-Tenant-Id': tenantId }
}

const errorText = (e: unknown, fallback: string) => {
  const err = e as {
    message?: string
    response?: { data?: { error?: string; message?: string } | string }
  }
  const body = err?.response?.data
  return (
    (typeof body === 'string' && body) ||
    (body as { error?: string } | undefined)?.error ||
    (body as { message?: string } | undefined)?.message ||
    err?.message ||
    fallback
  )
}

export const getInstanceAgentRuns = async (
  workflowId: number | string,
  instanceId: number | string,
  activityId?: string,
  options?: { skipCancellation?: boolean },
): Promise<InstanceAgentRun[]> => {
  const { data } = await axiosV6({
    headers: tenantHeaders(),
    method: 'GET',
    params: activityId ? { activityId } : undefined,
    skipCancellation: options?.skipCancellation,
    url: `/Workflows/${workflowId}/instances/${instanceId}/agent-runs`,
  })
  return Array.isArray(data?.runs) ? data.runs : []
}

/** Progress of the node's run while it runs; null when no run of that node is running. */
export const getAgentRunLive = async (
  workflowId: number | string,
  instanceId: number | string,
  activityId: string,
): Promise<AgentLiveRun | null> => {
  const { data } = await axiosV6({
    headers: tenantHeaders(),
    method: 'GET',
    params: { activityId },
    url: `/Workflows/${workflowId}/instances/${instanceId}/agent-runs/live`,
  })
  const live = data?.live
  return live && Array.isArray(live.steps) ? (live as AgentLiveRun) : null
}

export const getAgentBuilderStatus = async (): Promise<AgentBuilderStatus> => {
  const { data } = await axiosV6({
    headers: tenantHeaders(),
    method: 'GET',
    url: '/agent-builder/status',
  })
  return {
    enabled: Boolean(data?.enabled),
    permissions: Array.isArray(data?.permissions) ? data.permissions : [],
    tenantAllowed: Boolean(data?.tenantAllowed),
  }
}

/** Looks up the version row for `number`, then its summary (output schema). */
export const getAgentVersionSummary = async (
  slug: string,
  versionNumber: number,
  versionId?: string | null,
): Promise<AgentVersionSummary | null> => {
  if (versionId) return getAgentVersionSummaryById(versionId)
  const versions = await axiosV6({
    headers: tenantHeaders(),
    method: 'GET',
    url: `/agent-builder/agents/${encodeURIComponent(slug)}/versions`,
  })
  const row = (versions.data?.versions || []).find(
    (v: { id: string; number: number }) => v.number === versionNumber,
  )
  if (!row?.id) return null
  return getAgentVersionSummaryById(row.id)
}

export const getAgentVersionSummaryById = async (
  versionId: string,
): Promise<AgentVersionSummary | null> => {
  const { data } = await axiosV6({
    headers: tenantHeaders(),
    method: 'GET',
    url: `/agent-builder/agent-versions/${versionId}/summary`,
  })
  return (data?.summary as AgentVersionSummary) ?? null
}

export const getAgentRunRecord = async (runId: string) => {
  const { data } = await axiosV6({
    headers: tenantHeaders(),
    method: 'GET',
    params: { detail: 'summary' },
    url: `/agent-builder/runs/${runId}`,
  })
  return data as unknown
}

export const rerunAgent = async (
  workflowId: number | string,
  instanceId: number | string,
  payload: {
    activityId: string
    confirmMove?: boolean
    excludeDocIds?: string[]
    newDocIds?: string[]
  },
) => {
  const out: {
    data: AgentRerunResponse | null
    error: string
    /** The connection gave up before an answer came; the re-run goes on in the API. */
    stillRunning?: boolean
  } = {
    data: null,
    error: '',
  }
  const startedAt = Date.now()
  try {
    const { data } = await axiosV6({
      data: JSON.stringify(payload),
      headers: tenantHeaders(),
      method: 'POST',
      skipCancellation: true,
      url: `/Workflows/${workflowId}/instances/${instanceId}/agent/rerun`,
    })
    out.data = data
  } catch (e) {
    out.error = errorText(e, 'The agent could not be re-run.')
    const status = (e as { response?: { status?: number } })?.response?.status
    // A gateway timeout, a proxy that closed the request (499), or a long call that was cut without any answer.
    out.stillRunning =
      status === 499 ||
      status === 504 ||
      (!status && Date.now() - startedAt > 30_000)
  }
  return out
}
