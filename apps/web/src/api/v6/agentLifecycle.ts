import authUserStore from '@/stores/authUserStore'
import { axiosV6 } from '../axios'

/**
 * Agents module: list, create, import and templates (design section 4, slice A0).
 * The browser only talks to the .NET API under /agent-builder. Every rule
 * (status, "needs attention", review rate, import checks) is decided by the
 * server; this file only reshapes the answers. Bodies are read in camelCase or
 * snake_case so the client works with the contract fixtures too.
 */

const BASE = '/agent-builder'

export type AgentAccepts = 'both' | 'documents' | 'form'

export type AgentLifecycleStatus =
  'archived' | 'draft' | 'live' | 'live_changes_waiting'

export interface AgentOverviewItem {
  name: string
  /** Server decision: review rate above the threshold, or evaluation out of date. */
  needsAttention: boolean
  purpose: string
  slug: string
  status: AgentLifecycleStatus
  changesWaiting?: boolean
  evaluationState?: string
  lastRunAt?: string | null
  latestVersion?: number | null
  owner?: string
  /** Share of the last 30 days' runs a person stepped in on, 0-100; null when there are no runs. */
  reviewRate?: number | null
}

export interface AgentsModuleStatus {
  /** `status.features.agents_module` from the server (slice A0). */
  agentsModule: boolean
}

export interface AgentTemplateItem {
  description: string
  id: string
  name: string
  by?: string
  comingSoon?: boolean
  tag?: string
}

export interface CreateAgentInput {
  accepts: AgentAccepts
  name: string
  purpose: string
}

export interface CreatedAgent {
  slug: string
}

export interface ImportCheckResult {
  errors: string[]
  ok: boolean
  /** Plain sentence from the server, for example "Found 1 skill and 1 check". */
  summary: string
  warnings: string[]
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = Record<string, any>

const tenantHeaders = () => {
  const store = authUserStore.getState()
  const tenantId =
    store.session?.tenantId ||
    (store.identity as { tenantId?: string } | null)?.tenantId ||
    ''
  return { 'X-Tenant-Id': tenantId }
}

const pick = (raw: Raw, camel: string, snake: string) =>
  raw?.[camel] ?? raw?.[snake]

const STATUSES: AgentLifecycleStatus[] = [
  'archived',
  'draft',
  'live',
  'live_changes_waiting',
]

export const normalizeStatus = (value: unknown): AgentLifecycleStatus => {
  const s = String(value ?? '')
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
  return (STATUSES as string[]).includes(s)
    ? (s as AgentLifecycleStatus)
    : 'draft'
}

export const normalizeOverviewItem = (raw: Raw): AgentOverviewItem => {
  const rate = pick(raw, 'reviewRate', 'review_rate')
  const version = pick(raw, 'latestVersion', 'latest_version')
  const changesWaiting = Boolean(pick(raw, 'changesWaiting', 'changes_waiting'))
  let status = normalizeStatus(raw?.status)
  if (status === 'live' && changesWaiting) status = 'live_changes_waiting'
  return {
    changesWaiting,
    evaluationState: pick(raw, 'evaluationState', 'evaluation_state'),
    lastRunAt: pick(raw, 'lastRunAt', 'last_run_at') ?? null,
    latestVersion: typeof version === 'number' ? version : null,
    name: String(raw?.name ?? raw?.slug ?? ''),
    needsAttention: Boolean(pick(raw, 'needsAttention', 'needs_attention')),
    owner: raw?.owner ? String(raw.owner) : undefined,
    purpose: String(raw?.purpose ?? raw?.description ?? ''),
    reviewRate: typeof rate === 'number' ? rate : null,
    slug: String(raw?.slug ?? ''),
    status,
  }
}

export const normalizeTemplate = (raw: Raw): AgentTemplateItem => ({
  by: raw?.by ? String(raw.by) : undefined,
  comingSoon: Boolean(pick(raw, 'comingSoon', 'coming_soon')),
  description: String(raw?.description ?? ''),
  id: String(raw?.id ?? ''),
  name: String(raw?.name ?? ''),
  tag: raw?.tag ? String(raw.tag) : undefined,
})

const asStrings = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.map((x) => (typeof x === 'string' ? x : String(x?.message ?? '')))
    : []

export const normalizeImportCheck = (raw: Raw): ImportCheckResult => ({
  errors: asStrings(raw?.errors),
  ok: Boolean(raw?.ok ?? asStrings(raw?.errors).length === 0),
  summary: String(raw?.summary ?? ''),
  warnings: asStrings(raw?.warnings),
})

export const getAgentsModuleStatus = async (): Promise<AgentsModuleStatus> => {
  const { data } = await axiosV6({
    headers: tenantHeaders(),
    method: 'GET',
    url: `${BASE}/status`,
  })
  const features = data?.features ?? {}
  return {
    agentsModule: Boolean(pick(features, 'agentsModule', 'agents_module')),
  }
}

export const getAgentsOverview = async (): Promise<AgentOverviewItem[]> => {
  const { data } = await axiosV6({
    headers: tenantHeaders(),
    method: 'GET',
    url: `${BASE}/agents/overview`,
  })
  const rows = Array.isArray(data) ? data : (data?.agents ?? data?.items ?? [])
  return (rows as Raw[]).map(normalizeOverviewItem)
}

export const createAgent = async (
  input: CreateAgentInput,
): Promise<CreatedAgent> => {
  const { data } = await axiosV6({
    data: input,
    headers: tenantHeaders(),
    method: 'POST',
    url: `${BASE}/agents`,
  })
  return { slug: String(data?.slug ?? '') }
}

export const checkAgentImport = async (
  definition: string,
): Promise<ImportCheckResult> => {
  const { data } = await axiosV6({
    data: { definition },
    headers: tenantHeaders(),
    method: 'POST',
    params: { check: true },
    url: `${BASE}/agents/import`,
  })
  return normalizeImportCheck(data)
}

export const importAgent = async (
  definition: string,
): Promise<CreatedAgent> => {
  const { data } = await axiosV6({
    data: { definition },
    headers: tenantHeaders(),
    method: 'POST',
    url: `${BASE}/agents/import`,
  })
  return { slug: String(data?.slug ?? '') }
}

export const getAgentTemplates = async (): Promise<AgentTemplateItem[]> => {
  const { data } = await axiosV6({
    headers: tenantHeaders(),
    method: 'GET',
    url: `${BASE}/templates`,
  })
  const rows = Array.isArray(data) ? data : (data?.templates ?? [])
  return (rows as Raw[]).map(normalizeTemplate)
}

export const installAgentTemplate = async (
  id: string,
  name?: string,
): Promise<CreatedAgent> => {
  const { data } = await axiosV6({
    data: name ? { name } : {},
    headers: tenantHeaders(),
    method: 'POST',
    url: `${BASE}/templates/${encodeURIComponent(id)}/install`,
  })
  return { slug: String(data?.slug ?? '') }
}

/** Plain-language message from a failed call; never shows a status code. */
export const lifecycleErrorText = (e: unknown, fallback: string) => {
  const err = e as {
    response?: { data?: { error?: string; message?: string } | string }
  }
  const d = err?.response?.data
  const text = typeof d === 'string' ? d : (d?.error ?? d?.message)
  return text && !/^\d+$/.test(text) ? text : fallback
}
