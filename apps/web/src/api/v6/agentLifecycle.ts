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
  /** Released by EZOFIS into this tenant: read-only here, changed through the workflow step's settings. */
  managed?: boolean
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
  /** What it reads, for example `text` or `documents`. */
  accepts?: string[]
  by?: string
  comingSoon?: boolean
  /** What it gives back, in plain words. */
  givesBack?: string[]
  /** True when the account already has an agent made from this template. */
  installed?: boolean
  tag?: string
}

export interface CreateAgentInput {
  accepts: AgentAccepts
  name: string
  purpose: string
  kind?: 'chat'
}

export interface CreatedAgent {
  slug: string
  /** Template installs: the sample tables and test cases that came with the copy. */
  samples?: { tables: string[]; testCases: number }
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
  const share = pick(raw, 'reviewRate', 'review_rate')
  // The server sends a share (0-1, lifecycle-api.md); the list shows whole percent.
  const rate = typeof share === 'number' ? share * 100 : null
  const version =
    pick(raw, 'draftVersion', 'draft_version') ??
    pick(raw, 'currentVersion', 'current_version') ??
    pick(raw, 'latestVersion', 'latest_version')
  const changesWaiting = Boolean(pick(raw, 'changesWaiting', 'changes_waiting'))
  let status = normalizeStatus(raw?.status)
  if (status === 'live' && changesWaiting) status = 'live_changes_waiting'
  return {
    changesWaiting,
    evaluationState: pick(raw, 'evaluationState', 'evaluation_state'),
    lastRunAt: pick(raw, 'lastRunAt', 'last_run_at') ?? null,
    latestVersion: typeof version === 'number' ? version : null,
    managed: raw?.managed === true,
    name: String(raw?.name ?? raw?.slug ?? ''),
    needsAttention: Boolean(pick(raw, 'needsAttention', 'needs_attention')),
    owner: raw?.owner ? String(raw.owner) : undefined,
    purpose: String(raw?.purpose ?? raw?.description ?? ''),
    reviewRate: typeof rate === 'number' ? rate : null,
    slug: String(raw?.slug ?? ''),
    status,
  }
}

const strings = (v: unknown): string[] | undefined =>
  Array.isArray(v) ? v.map(String) : undefined

/** The server sends `title`, `summary`, `category` and `gives_back` (lifecycle-api.md); older shapes are still read. */
export const normalizeTemplate = (raw: Raw): AgentTemplateItem => {
  const tag = raw?.category ?? raw?.tag
  return {
    accepts: strings(raw?.accepts),
    by: raw?.by ? String(raw.by) : undefined,
    comingSoon: Boolean(pick(raw, 'comingSoon', 'coming_soon')),
    description: String(raw?.summary ?? raw?.description ?? ''),
    givesBack: strings(pick(raw, 'givesBack', 'gives_back')),
    id: String(raw?.id ?? ''),
    ...(raw?.installed ? { installed: true } : {}),
    name: String(raw?.title ?? raw?.name ?? ''),
    tag: tag ? String(tag) : undefined,
  }
}

/** Create, import and install answer `{ agent: { slug, ... }, ... }`. */
export const createdAgentFrom = (data: Raw): CreatedAgent => {
  const samples = data?.template?.samples
  return {
    slug: String(data?.agent?.slug ?? data?.slug ?? ''),
    ...(samples
      ? {
          samples: {
            tables: strings(samples.tables) ?? [],
            testCases: Number(pick(samples, 'testCases', 'test_cases') ?? 0),
          },
        }
      : {}),
  }
}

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

// The screen's choice as the API takes it: a list of "text" and "documents".
const ACCEPTED: Record<AgentAccepts, string[]> = {
  both: ['text', 'documents'],
  documents: ['documents'],
  form: ['text'],
}

/**
 * One agent by slug (`GET agents/{slug}`). Unlike the list, it also finds a
 * workflow's own copy ("Keep in this workflow only"), which the list hides.
 * Null when the agent does not exist.
 */
export const getAgentOne = async (
  slug: string,
): Promise<AgentOverviewItem | null> => {
  try {
    const { data } = await axiosV6({
      headers: tenantHeaders(),
      method: 'GET',
      url: `${BASE}/agents/${encodeURIComponent(slug)}`,
    })
    return data && typeof data === 'object' ? normalizeOverviewItem(data) : null
  } catch (e) {
    if ((e as { response?: { status?: number } })?.response?.status === 404)
      return null
    throw e
  }
}

export const createAgent = async (
  input: CreateAgentInput,
): Promise<CreatedAgent> => {
  const { data } = await axiosV6({
    data: { ...input, accepts: ACCEPTED[input.accepts] },
    headers: tenantHeaders(),
    method: 'POST',
    url: `${BASE}/agents`,
  })
  return createdAgentFrom(data)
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
  return createdAgentFrom(data)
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
  slug?: string,
): Promise<CreatedAgent> => {
  const { data } = await axiosV6({
    data: { ...(name ? { name } : {}), ...(slug ? { slug } : {}) },
    headers: tenantHeaders(),
    method: 'POST',
    url: `${BASE}/templates/${encodeURIComponent(id)}/install`,
  })
  return createdAgentFrom(data)
}

type ErrorBody = {
  detail?: unknown
  error?: string
  message?: string
  suggested_slug?: string
  suggestedSlug?: string
}

const errorBody = (e: unknown): ErrorBody | string | undefined =>
  (e as { response?: { data?: ErrorBody | string } })?.response?.data

/**
 * Plain-language message from a failed call: the server's sentence (`detail`
 * or `message`), never a status code or an error code such as `slug_exists`.
 */
export const lifecycleErrorText = (e: unknown, fallback: string) => {
  const d = errorBody(e)
  const text =
    typeof d === 'string'
      ? d
      : typeof d?.detail === 'string'
        ? d.detail
        : (d?.message ?? d?.error)
  return text && !/^\d+$/.test(text) && !/^[a-z]+(_[a-z]+)+$/.test(text)
    ? text
    : fallback
}

/** The free name the server offers when the chosen one is taken (409 `slug_exists`), else null. */
export const suggestedSlugOf = (e: unknown): null | string => {
  const d = errorBody(e)
  if (!d || typeof d === 'string' || d.error !== 'slug_exists') return null
  return d.suggested_slug ?? d.suggestedSlug ?? null
}

/** Rename an agent or change its purpose (`PATCH agents/{slug}`, action `edit`). */
export const updateAgent = async (
  slug: string,
  input: { name?: string; purpose?: string },
): Promise<void> => {
  await axiosV6({
    data: input,
    headers: tenantHeaders(),
    method: 'PATCH',
    url: `${BASE}/agents/${encodeURIComponent(slug)}`,
  })
}

/**
 * Archive an agent (`POST agents/{slug}/archive`, action `delete`). Workflows
 * that use it make the server answer 409 `in_use` unless `confirmInUse`.
 */
export const archiveAgent = async (
  slug: string,
  confirmInUse = false,
): Promise<void> => {
  await axiosV6({
    data: confirmInUse ? { confirm_in_use: true } : {},
    headers: tenantHeaders(),
    method: 'POST',
    url: `${BASE}/agents/${encodeURIComponent(slug)}/archive`,
  })
}

/** Restore an archived agent (`POST agents/{slug}/restore`). */
export const restoreAgent = async (slug: string): Promise<void> => {
  await axiosV6({
    data: {},
    headers: tenantHeaders(),
    method: 'POST',
    url: `${BASE}/agents/${encodeURIComponent(slug)}/restore`,
  })
}

/**
 * Delete an agent that was never live and has no runs (`DELETE agents/{slug}`).
 * Anything with history must be archived instead; the server says so.
 */
export const deleteAgent = async (slug: string): Promise<void> => {
  await axiosV6({
    headers: tenantHeaders(),
    method: 'DELETE',
    url: `${BASE}/agents/${encodeURIComponent(slug)}`,
  })
}

/** The newest version's definition as YAML for download (`GET agents/{slug}/definition`, action `export`). */
export const exportAgentDefinition = async (
  slug: string,
  format: 'json' | 'yaml' = 'yaml',
): Promise<{ content: string; filename: string }> => {
  const { data } = await axiosV6({
    headers: tenantHeaders(),
    method: 'GET',
    params: { format },
    url: `${BASE}/agents/${encodeURIComponent(slug)}/definition`,
  })
  const d = (data ?? {}) as Raw
  return {
    content: typeof d.content === 'string' ? d.content : '',
    filename: typeof d.filename === 'string' ? d.filename : `${slug}.yaml`,
  }
}

/** True when the server refused because workflows still use the agent. */
export const isInUseError = (e: unknown): boolean =>
  (errorBody(e) as ErrorBody | undefined)?.error === 'in_use'

export interface NameChanges {
  added: string[]
  removed: string[]
}

/** What "Import a new version" would change, by name (from `?check=true`). */
export interface NewVersionCheck {
  changes: null | {
    changed: boolean
    instructionsChanged: boolean
    ruleSets: NameChanges
    skills: NameChanges
    tables: NameChanges
    tools: NameChanges
  }
  issues: string[]
  ok: boolean
  warnings: string[]
}

const names = (raw: Raw | undefined): NameChanges => ({
  added: asStrings(raw?.added),
  removed: asStrings(raw?.removed),
})

const issueText = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.map((i) =>
        typeof i === 'string'
          ? i
          : [i?.path, i?.message].filter(Boolean).join(': '),
      )
    : []

export const normalizeNewVersionCheck = (raw: Raw): NewVersionCheck => {
  const c = raw?.changes as Raw | null | undefined
  return {
    changes: c
      ? {
          changed: Boolean(c.changed),
          instructionsChanged: Boolean(
            pick(c, 'instructionsChanged', 'instructions_changed'),
          ),
          ruleSets: names(pick(c, 'ruleSets', 'rule_sets')),
          skills: names(c.skills),
          tables: names(c.tables),
          tools: names(c.tools),
        }
      : null,
    issues: issueText(raw?.issues),
    ok: Boolean(raw?.ok),
    warnings: asStrings(raw?.warnings),
  }
}

/**
 * Check a definition file as this agent's next version
 * (`PUT agents/{slug}/definition?check=true`, action `edit`). Stores nothing.
 * `adopt`: a file made for another agent is saved into this one, which keeps
 * its own id and name.
 */
export const checkNewVersion = async (
  slug: string,
  definition: string,
): Promise<NewVersionCheck> => {
  const { data } = await axiosV6({
    data: { adopt: true, definition },
    headers: tenantHeaders(),
    method: 'PUT',
    params: { check: true },
    url: `${BASE}/agents/${encodeURIComponent(slug)}/definition`,
  })
  return normalizeNewVersionCheck(data ?? {})
}

/** Save a definition file as this agent's next version: live at once, or a draft when the tenant's evaluation gate is on. */
export const saveNewVersion = async (
  slug: string,
  definition: string,
  etag: string,
): Promise<{ live: boolean; warnings: string[] }> => {
  const { data } = await axiosV6({
    data: { adopt: true, definition, etag },
    headers: tenantHeaders(),
    method: 'PUT',
    url: `${BASE}/agents/${encodeURIComponent(slug)}/definition`,
  })
  return { live: Boolean(data?.live), warnings: asStrings(data?.warnings) }
}
