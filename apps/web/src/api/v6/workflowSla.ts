import authUserStore from '@/stores/authUserStore'
import { axiosV6 } from '../axios'
import { getV6ApiErrorMessage } from './auth'

/**
 * Workflow SLA helpers (workflow settings › SLA):
 * POST /workflow-sla/preview — run unsaved Advanced rules against sample form values;
 * GET /workflow-sla/{workflowId}/instances/{instanceId}/history — a ticket's SLA timers.
 */

const BASE_URL = '/workflow-sla'

const tenantHeaders = () => {
  const store = authUserStore.getState()
  const tenantId =
    store.session?.tenantId ||
    (store.identity as { tenantId?: string } | null)?.tenantId ||
    ''
  return tenantId ? { 'X-Tenant-Id': tenantId } : undefined
}

export type SlaPreviewRequest = {
  businessHours: {
    timeZone: string
    workDays: string[]
    workHours: { from: string; to: string }
  }
  /** UTC ISO time the request is created. */
  createdAtUtc: string
  /** Workflow form field id → value. */
  formValues: Record<string, string>
  slaSettings: unknown
}

export type SlaPreviewResult = {
  businessHours: boolean
  createdAtUtc: string
  errors: string[]
  log: string[]
  targets: SlaPreviewTarget[]
  timeZone: null | string
}

export type SlaPreviewTarget = {
  breachAction: null | string
  entryId: string
  entryName: string
  escalationUsers: string[]
  notifyUsers: string[]
  resolution: null | string
  resolutionDueUtc: null | string
  response: null | string
  responseDueUtc: null | string
  ruleId: string
  ruleName: string
}

export const previewWorkflowSla = async (
  body: SlaPreviewRequest,
): Promise<SlaPreviewResult> => {
  try {
    const { data } = await axiosV6.post(`${BASE_URL}/preview`, body, {
      headers: tenantHeaders(),
      skipCancellation: true,
    })
    return data as SlaPreviewResult
  } catch (e: unknown) {
    const data = (e as { response?: { data?: unknown } })?.response?.data
    throw new Error(getV6ApiErrorMessage(data, 'Could not preview the SLA.'))
  }
}

/** One place a workflow uses an SLA form: its whole-request SLA, or a stage's SLA. */
export type SlaFormUsage = {
  /** The request decides, so any entry of the form may be used. */
  anyEntry: boolean
  /** Entries this SLA names. */
  entryIds: string[]
  formId: string
  published: boolean
  scope: 'stage' | 'workflow'
  stageId: null | string
  stageName: null | string
  workflowId: string
  workflowName: string
}

export const getSlaFormUsage = async (): Promise<SlaFormUsage[]> => {
  const { data } = await axiosV6.get(`${BASE_URL}/form-usage`, {
    headers: tenantHeaders(),
    skipCancellation: true,
  })
  return (data ?? []) as SlaFormUsage[]
}

export const slaFormUsageQueryOptions = () => ({
  queryFn: getSlaFormUsage,
  queryKey: ['workflow-sla', 'form-usage'] as const,
  staleTime: 60_000,
})

export type SlaHistory = {
  evaluatedAtUtc: null | string
  evaluationJson: null | string
  matched: boolean | null
  timers: SlaTimerRow[]
}

export type SlaTimerRow = {
  attempts: number
  dueAtUtc: string
  id: number
  outcome: null | string
  processedAtUtc: null | string
  ruleId: string
  scope: string
  snapshotJson: null | string
  status: 'cancelled' | 'failed' | 'fired' | 'pending'
}

export const getWorkflowSlaHistory = async (
  workflowId: string,
  instanceId: string,
): Promise<SlaHistory> => {
  const { data } = await axiosV6.get(
    `${BASE_URL}/${workflowId}/instances/${instanceId}/history`,
    { headers: tenantHeaders() },
  )
  return data as SlaHistory
}

/** Workflows with a response SLA (on a stage) and / or a resolution SLA. */
export type SlaOverviewRow = {
  resolution: boolean
  response: boolean
  workflowId: string
}

export const getWorkflowSlaOverview = async (): Promise<SlaOverviewRow[]> => {
  const { data } = await axiosV6.get(`${BASE_URL}/overview`, {
    headers: tenantHeaders(),
    skipCancellation: true,
  })
  return (data ?? []) as SlaOverviewRow[]
}

export const slaOverviewQueryOptions = () => ({
  queryFn: getWorkflowSlaOverview,
  queryKey: ['workflow-sla', 'overview'] as const,
  staleTime: 60_000,
})

export type SlaReport = {
  resolution: SlaReportRow[]
  resolutionConfigured: boolean
  responseConfigured: boolean
  responseStages: SlaReportStage[]
  usesRequestTitle: boolean
}

/** One email or SMS an SLA timer sent. */
export type SlaReportMessage = {
  address: string
  channel: string
  createdAtUtc: string
  error: null | string
  recipientName: null | string
  sentAtUtc: null | string
  status: 'failed' | 'pending' | 'sent'
}

/** One SLA timer of a request and what it sent. */
export type SlaReportRow = {
  dueAtUtc: string
  instanceId: string
  kind: null | string
  messages: SlaReportMessage[]
  outcome: null | string
  processedAtUtc: null | string
  requestCreatedAtUtc: null | string
  requestNo: null | string
  requestTitle: null | string
  slaName: string
  status: 'cancelled' | 'failed' | 'fired' | 'pending'
  timerId: number
}

export type SlaReportStage = {
  rows: SlaReportRow[]
  stageId: string
  stageName: string
}

export const getWorkflowSlaReport = async (
  workflowId: string,
): Promise<SlaReport> => {
  const { data } = await axiosV6.get(`${BASE_URL}/${workflowId}/report`, {
    headers: tenantHeaders(),
    skipCancellation: true,
  })
  return data as SlaReport
}

export const getWorkflowSlaInstanceReport = async (
  workflowId: string,
  instanceId: string,
): Promise<SlaReport> => {
  const { data } = await axiosV6.get(
    `${BASE_URL}/${workflowId}/instances/${instanceId}/report`,
    { headers: tenantHeaders(), skipCancellation: true },
  )
  return data as SlaReport
}

/** A running (pending) or triggered (fired) SLA timer of a request. */
export type SlaLiveTimer = {
  /** The stage of a response SLA; null for resolution. */
  activityId: null | string
  dueAtUtc: string
  instanceId: string
  kind: null | string
  scope: 'resolution' | 'response'
  slaName: string
  status: 'fired' | 'pending'
  workflowId: string
}

type LiveKey = { instanceId: string; workflowId: string }

// Every request card asks for its own timers; the asks made in the same moment go out as one call.
let liveQueue: {
  key: LiveKey
  reject: (e: unknown) => void
  resolve: (timers: SlaLiveTimer[]) => void
}[] = []
let liveTimer: null | ReturnType<typeof setTimeout> = null

const flushLive = async () => {
  const batch = liveQueue
  liveQueue = []
  liveTimer = null
  const unique = new Map<string, LiveKey>()
  for (const { key } of batch)
    unique.set(`${key.workflowId}:${key.instanceId}`, key)
  try {
    const { data } = await axiosV6.post(
      `${BASE_URL}/live`,
      [...unique.values()],
      { headers: tenantHeaders(), skipCancellation: true },
    )
    const timers = (data ?? []) as SlaLiveTimer[]
    for (const { key, resolve } of batch) {
      resolve(
        timers.filter(
          (timer) =>
            timer.instanceId === key.instanceId &&
            timer.workflowId === key.workflowId,
        ),
      )
    }
  } catch (e) {
    for (const { reject } of batch) reject(e)
  }
}

/** The request's running and triggered SLA timers (batched with the other cards on screen). */
export const getRequestSlaLive = (key: LiveKey): Promise<SlaLiveTimer[]> =>
  new Promise((resolve, reject) => {
    liveQueue.push({ key, reject, resolve })
    if (liveQueue.length >= 200) {
      if (liveTimer) clearTimeout(liveTimer)
      void flushLive()
    } else if (!liveTimer) {
      liveTimer = setTimeout(() => void flushLive(), 60)
    }
  })
