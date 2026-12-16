import authUserStore from '@/stores/authUserStore'
import type { AuditEnvironment, AuditEventRow } from './auditLogs'
import { axiosV6 } from '../axios'

/** Dashboard › Monitoring (one log database per customer). API: services/api MonitoringController. */

export type AlertMetric =
  | 'credits'
  | 'failed_runs'
  | 'failed_sign_ins'
  | 'failure_rate'
  | 'review_rate'
  | 'slow_runs'
  | 'system_failures'

export interface AlertNotice {
  channel: 'email' | 'teams'
  ok: boolean
  to: string
}

export interface AlertRow {
  acknowledgedAt: null | string
  acknowledgedBy: null | string
  agent: null | string
  environment: AuditEnvironment
  firedAt: string
  id: string
  metric: AlertMetric
  notified: AlertNotice[]
  resolvedAt: null | string
  ruleId: null | string
  ruleName: string
  severity: AlertSeverity
  state: 'acknowledged' | 'open' | 'resolved'
  threshold: number
  value: number
  windowMinutes: number
}

export interface AlertRule {
  agent: null | string
  createdAt: string
  createdBy: null | string
  enabled: boolean
  environment: AuditEnvironment
  hasTeamsWebhook: boolean
  id: string
  metric: AlertMetric
  name: string
  notifyEmails: string[]
  severity: AlertSeverity
  threshold: number
  updatedAt: string
  windowMinutes: number
}

/** teamsWebhook: undefined keeps the saved one, '' removes it. */
export interface AlertRuleInput {
  agent: null | string
  enabled: boolean
  environment: AuditEnvironment
  metric: AlertMetric
  name: string
  notifyEmails: string[]
  severity: AlertSeverity
  threshold: number
  windowMinutes: number
  teamsWebhook?: string
}

export type AlertSeverity = 'critical' | 'warning'

export interface MonitoringAgent {
  agent: string
  avgMs: number | null
  credits: number
  failed: number
  finished: number
  kind: string | null
  p95Ms: number | null
  review: number
  runs: number
  slowestMs: number | null
  /** Agent Builder version of the newest run, e.g. "v7". */
  version?: null | string
}

/** Runs of one agent per point, in the order of MonitoringSnapshot.series. */
export interface MonitoringAgentSeries {
  agent: string
  runs: number[]
}

// ---------------------------------------------------------------- alerts

export interface MonitoringAlertsView {
  alerts: AlertRow[]
  environment: AuditEnvironment
  /** False until scripts/2026-12-15_audit_log_alerts.sql ran on this log database. */
  ready: boolean
  rules: AlertRule[]
}

export interface MonitoringPoint {
  at: string
  avgMs: number | null
  credits: number
  events: number
  failed: number
  finished: number
  review: number
  runs: number
  /** Slowest 5% of the runs that ended in this point. */
  p95Ms?: null | number
}

export type MonitoringRange = '1h' | '24h' | '7d' | '30d'

export interface MonitoringSnapshot {
  agent: string | null
  agents: MonitoringAgent[]
  categories: Array<{ category: string; events: number }>
  environment: AuditEnvironment
  failureCauses: Array<{ cause: string; runs: number }>
  from: string
  latestFailures: AuditEventRow[]
  /** Null until the alert tables are in this log database. */
  openAlerts: null | number
  previous: MonitoringTiles
  range: MonitoringRange
  series: MonitoringPoint[]
  signIns: Array<{ at: string; failed: number; succeeded: number }>
  step: '5m' | '1h' | '1d'
  systems: MonitoringSystem[]
  tiles: MonitoringTiles
  to: string
  /** One line per busiest agent on "Runs by agent". */
  agentSeries?: MonitoringAgentSeries[] | null
  /** Agent runs in progress now (started in the last day, not finished). */
  running?: number
  /** "Where the time goes": average time of each step of stepsAgent (the chosen agent, or the busiest). */
  steps?: MonitoringStep[] | null
  stepsAgent?: null | string
}

export interface MonitoringStep {
  avgMs: number | null
  name: string
  runs: number
}

export interface MonitoringSystem {
  avgMs: number | null
  calls: number
  failed: number
  lastFailedAt: string | null
  p95Ms: number | null
  system: string
  /** Agents whose calls these were. */
  agents?: null | string[]
}

export interface MonitoringTiles {
  avgMs: number | null
  credits: number
  events: number
  failed: number
  finished: number
  p95Ms: number | null
  review: number
  runs: number
  slowestMs: number | null
}

export async function acknowledgeAlert(
  id: string,
  environment: AuditEnvironment,
): Promise<void> {
  await axiosV6.post(`/audit/monitoring/alerts/${id}/acknowledge`, null, {
    headers: tenantHeaders(),
    params: { environment },
  })
}

export async function deleteAlertRule(
  id: string,
  environment: AuditEnvironment,
): Promise<void> {
  await axiosV6.delete(`/audit/monitoring/alert-rules/${id}`, {
    headers: tenantHeaders(),
    params: { environment },
  })
}

export async function getMonitoring(
  q: { agent?: string; environment?: AuditEnvironment; range: MonitoringRange },
  signal?: AbortSignal,
): Promise<MonitoringSnapshot> {
  const params: Record<string, string> = { range: q.range }
  if (q.environment) params.environment = q.environment
  if (q.agent) params.agent = q.agent
  const { data } = await axiosV6.get<MonitoringSnapshot>('/audit/monitoring', {
    headers: tenantHeaders(),
    params,
    signal,
  })
  return data
}

export async function getMonitoringAlerts(
  environment: AuditEnvironment | undefined,
  signal?: AbortSignal,
): Promise<MonitoringAlertsView> {
  const { data } = await axiosV6.get<MonitoringAlertsView>(
    '/audit/monitoring/alerts',
    {
      headers: tenantHeaders(),
      params: environment ? { environment } : undefined,
      signal,
    },
  )
  return data
}

export async function saveAlertRule(
  id: null | string,
  rule: AlertRuleInput,
): Promise<AlertRule> {
  const { data } = id
    ? await axiosV6.put<AlertRule>(
        `/audit/monitoring/alert-rules/${id}`,
        rule,
        { headers: tenantHeaders() },
      )
    : await axiosV6.post<AlertRule>('/audit/monitoring/alert-rules', rule, {
        headers: tenantHeaders(),
      })
  return data
}

export async function testAlertRule(
  id: string,
  environment: AuditEnvironment,
): Promise<AlertNotice[]> {
  const { data } = await axiosV6.post<{ sent: AlertNotice[] }>(
    `/audit/monitoring/alert-rules/${id}/test`,
    null,
    {
      headers: tenantHeaders(),
      params: { environment },
    },
  )
  return data.sent
}

function tenantHeaders() {
  const store = authUserStore.getState()
  const tenantId =
    store.session?.tenantId ||
    (store.identity as null | { tenantId?: string })?.tenantId ||
    ''
  return tenantId ? { 'X-Tenant-Id': tenantId } : undefined
}
