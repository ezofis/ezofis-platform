import authUserStore from '@/stores/authUserStore'
import { axiosV6 } from '../axios'

/** Settings › Audit & Logs (one log database per customer). API: services/api AuditLogsController. */

/** An agent seen in the last 90 days; `kind` is `builtin` or `builder` when known. */
export interface AuditAgentOption {
  kind: string | null
  name: string
}
export interface AuditChange {
  field?: string
  large?: boolean
  new?: unknown
  old?: unknown
}

export type AuditEnvironment = 'app' | 'sandbox'

export interface AuditEventDetail {
  changes: AuditChange[] | Record<string, unknown> | null
  context: Record<string, unknown> | null
  correlationId: string | null
  durationMs: number | null
  event: AuditEventRow
  httpMethod: string | null
  ipAddress: string | null
  path: string | null
  source: string
  statusCode: number | null
}

export interface AuditEventQuery {
  from: string
  to: string
  actorType?: string
  agent?: string
  category?: string
  environment?: AuditEnvironment
  result?: string
  search?: string
  severity?: string
  view?: AuditView
}

export interface AuditEventRow {
  action: string
  actorEmail: string | null
  actorName: string | null
  actorType: 'user' | 'agent' | 'system' | 'api_key' | 'integration' | string
  agent: string | null
  agentKind: string | null
  category: string
  createdAt: string
  id: string
  result: 'success' | 'failed' | 'review' | 'denied' | string
  runId: string | null
  severity: 'info' | 'warning' | 'error' | 'critical' | string
  targetId: string | null
  targetName: string | null
  targetType: string | null
  title: string
  /** Where the entry lives, by name: the ticket's workflow, a field's folder, a member's role or group. */
  place?: string | null
  placeType?: 'workflow' | 'folder' | 'role' | 'group' | 'menu' | string | null
}

export interface AuditEventsPage {
  beforeLivePeriod: boolean
  from: string
  items: AuditEventRow[]
  nextCursor: string | null
  to: string
}

export interface AuditRetentionRule {
  archive: boolean
  archiveYears: number | null
  environment: AuditEnvironment
  liveMonths: number
  table: 'events' | 'agent_runs' | 'agent_run_steps' | string
}

export interface AuditRun {
  agent: string
  agentKind: string | null
  agentVersion: string | null
  credits: number | null
  durationMs: number | null
  errorCode: string | null
  finishedAt: string | null
  inputTokens: number | null
  model: string | null
  outcome: 'finished' | 'review' | 'failed' | string | null
  outcomeReason: string | null
  outputTokens: number | null
  runId: string
  startedAt: string
  startedBy: string | null
  stepList: AuditRunStep[]
  steps: number | null
  subjectId: string | null
  subjectName: string | null
  subjectType: string | null
  triggerType: string | null
}

export interface AuditRunStep {
  durationMs: number | null
  errorMessage: string | null
  evidence: Record<string, unknown> | null
  inputTokens: number | null
  model: string | null
  name: string
  outputTokens: number | null
  seq: number
  startedAt: string
  status: 'done' | 'review' | 'failed' | 'skipped' | string
  summary: string | null
}

export interface AuditStatus {
  agents: AuditAgentOption[]
  enabled: boolean
  environment: AuditEnvironment | null
  retention: AuditRetentionRule[]
}

export type AuditView = 'all' | 'ai' | 'security' | 'changes' | 'attention'

/** How many entries each quick view holds for the current filters. */
export interface AuditViewCounts {
  ai: number
  all: number
  attention: number
  changes: number
  security: number
}

/** Downloads the CSV of the current filter (at most 100,000 rows). */
export async function exportAuditLogs(q: AuditEventQuery): Promise<void> {
  const response = await axiosV6.get<Blob>('/audit/export', {
    headers: tenantHeaders(),
    params: queryParams(q),
    responseType: 'blob',
    skipCancellation: true,
  })
  const disposition = String(response.headers['content-disposition'] || '')
  const name =
    /filename="?([^";]+)"?/i.exec(disposition)?.[1] || 'audit-logs.csv'
  const url = URL.createObjectURL(response.data)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** The numbers on the quick-view tabs (same filters as the list, the view left out). */
export async function getAuditCounts(
  q: AuditEventQuery,
  signal?: AbortSignal,
): Promise<AuditViewCounts> {
  const { view: _view, ...rest } = q
  const { data } = await axiosV6.get<AuditViewCounts>('/audit/counts', {
    headers: tenantHeaders(),
    params: queryParams(rest),
    signal,
  })
  return data
}

export async function getAuditEvent(
  id: string,
  environment?: AuditEnvironment,
): Promise<AuditEventDetail> {
  const { data } = await axiosV6.get<AuditEventDetail>(`/audit/events/${id}`, {
    headers: tenantHeaders(),
    params: environment ? { environment } : undefined,
  })
  return data
}

export async function getAuditEvents(
  q: AuditEventQuery,
  cursor?: string | null,
  signal?: AbortSignal,
): Promise<AuditEventsPage> {
  const { data } = await axiosV6.get<AuditEventsPage>('/audit/events', {
    headers: tenantHeaders(),
    params: { ...queryParams(q), ...(cursor ? { cursor } : {}) },
    signal,
  })
  return data
}

export async function getAuditRun(
  runId: string,
  environment?: AuditEnvironment,
): Promise<AuditRun> {
  const { data } = await axiosV6.get<AuditRun>(`/audit/runs/${runId}`, {
    headers: tenantHeaders(),
    params: environment ? { environment } : undefined,
  })
  return data
}

export async function getAuditStatus(): Promise<AuditStatus> {
  const { data } = await axiosV6.get<AuditStatus>('/audit/status', {
    headers: tenantHeaders(),
  })
  return data
}

export async function requestArchivedLogs(body: {
  environment?: AuditEnvironment
  month: string
  reason?: string
}): Promise<void> {
  await axiosV6.post('/audit/archive-requests', body, {
    headers: tenantHeaders(),
    skipCancellation: true,
  })
}

function queryParams(q: AuditEventQuery) {
  const params: Record<string, string> = { from: q.from, to: q.to }
  if (q.environment) params.environment = q.environment
  if (q.view && q.view !== 'all') params.view = q.view
  if (q.category) params.category = q.category
  if (q.agent) params.agent = q.agent
  if (q.actorType) params.actorType = q.actorType
  if (q.result) params.result = q.result
  if (q.severity) params.severity = q.severity
  if (q.search?.trim()) params.search = q.search.trim()
  return params
}

function tenantHeaders() {
  const store = authUserStore.getState()
  const tenantId =
    store.session?.tenantId ||
    (store.identity as null | { tenantId?: string })?.tenantId ||
    ''
  return tenantId ? { 'X-Tenant-Id': tenantId } : undefined
}
