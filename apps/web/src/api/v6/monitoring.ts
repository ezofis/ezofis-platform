import authUserStore from '@/stores/authUserStore'
import type { AuditEnvironment, AuditEventRow } from './auditLogs'
import { axiosV6 } from '../axios'

/** Dashboard › Monitoring (one log database per customer). API: services/api MonitoringController. */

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
  previous: MonitoringTiles
  range: MonitoringRange
  series: MonitoringPoint[]
  signIns: Array<{ at: string; failed: number; succeeded: number }>
  step: '5m' | '1h' | '1d'
  systems: MonitoringSystem[]
  tiles: MonitoringTiles
  to: string
}

export interface MonitoringSystem {
  avgMs: number | null
  calls: number
  failed: number
  lastFailedAt: string | null
  p95Ms: number | null
  system: string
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

function tenantHeaders() {
  const store = authUserStore.getState()
  const tenantId =
    store.session?.tenantId ||
    (store.identity as null | { tenantId?: string })?.tenantId ||
    ''
  return tenantId ? { 'X-Tenant-Id': tenantId } : undefined
}
