import { axiosV6 } from '../axios'

export type GatewayBox = {
  address: string
  has_key: boolean
  key: string
  model: string
}

export type GatewayDecision = {
  attempts: number
  burgr_pinned?: boolean | null
  burgr_status?: null | string
  burgr_why?: string[]
  content_mode?: null | string
  error_types?: string[]
  fell_back: boolean
  intent: null | string
  model_used?: null | string
  models_tried: string[]
  ok: boolean
  private_mode?: null | string
  retries: number
  tenant_id?: null | string
  total_ms: number
  ts: number
}

export type GatewayDecisions = {
  capacity: number
  decisions: GatewayDecision[]
  kept: number
}

export type GatewayField = {
  group: string
  help?: string
  label: string
  max?: number
  min?: number
  name: string
  overridden: boolean
  type: GatewayFieldKind
  value: boolean | number | string
  values?: string[]
}

export type GatewayFieldKind = 'bool' | 'enum' | 'float' | 'int' | 'text'

export type GatewayOverview = {
  answer_checks: {
    checked: number
    escalated: number
    failed: number
    reasons: Record<string, number>
  }
  burgr: {
    configured: boolean
    status: {
      breaker_open?: boolean
      content_mode?: string
      timeout_seconds?: number
    }
  }
  fields: GatewayField[]
  private_boxes: GatewayBox[]
  routing: { goal: string; goals: string[]; prompt_check: boolean }
  stats: GatewayStats
}

export type GatewaySettingsUpdate = {
  routing?: { goal?: string; prompt_check?: boolean }
  settings?: Record<string, boolean | number | string>
}

export type GatewayStats = {
  burgr_skipped_or_down?: number
  by_model?: Record<string, number>
  calls: number
  failed?: number
  fell_back?: number
  p50_ms?: number
  p95_ms?: number
  pinned?: number
  retried?: number
}

export type StaffMe = {
  isStaff: boolean
  sections: StaffSection[]
}

export type StaffSection = {
  description: string
  id: string
  title: string
}

const base = '/admin/ai-gateway'

export const getStaffMe = async (): Promise<StaffMe> =>
  (await axiosV6.get<StaffMe>('/admin/staff/me')).data

export const getGatewayOverview = async (): Promise<GatewayOverview> =>
  (await axiosV6.get<GatewayOverview>(`${base}/overview`)).data

export const getGatewayDecisions = async (params: {
  limit?: number
  onlyProblems?: boolean
  tenant?: string
}): Promise<GatewayDecisions> =>
  (await axiosV6.get<GatewayDecisions>(`${base}/decisions`, { params })).data

export const updateGatewaySettings = async (
  body: GatewaySettingsUpdate,
): Promise<GatewayOverview> =>
  (await axiosV6.put<GatewayOverview>(`${base}/settings`, body)).data

export const resetGatewaySettings = async (): Promise<GatewayOverview> =>
  (await axiosV6.post<GatewayOverview>(`${base}/settings/reset`, {})).data

// ---- per customer: inference points, models and fallbacks, Burgr dry run, policy ----

export type AgentModelBody = {
  fallback2_model_id?: null | string
  fallback_model_id?: null | string
  model_id: null | string
}

export type CatalogModelOption = {
  id: string
  label: string
  model: string
  region?: null | string
  slug: string
}

export type InferencePoint = {
  description: string
  fallbacks: ModelRef[]
  model: ModelRef
  name: string
  own_row: boolean
  recent?: LastCall | null
  slug: string
  source: 'agent' | 'system' | 'tenant'
}

export type LastCall = {
  burgr_status?: null | string
  fell_back: boolean
  model_used?: null | string
  models_tried: string[]
  ok: boolean
  retries: number
  total_ms?: number
  ts: number
}

export type ModelRef = { label: string; slug: null | string }

export type PolicyField = {
  global_value: boolean | string
  help: string
  label: string
  name: string
  note?: null | string
  tenant_value: boolean | null | string
  type: 'bool' | 'enum'
  values?: string[]
}

export type SampleResult = {
  agent_slug?: string
  error_type?: string
  goal?: string
  message?: string
  not_callable?: string[]
  private_mode?: string
  ranking?: SampleRow[]
  sample?: string
  status: 'burgr_unavailable' | 'no_key' | 'no_models' | 'ok'
  use_case?: string
  why?: string[]
}

export type SampleRow = {
  days_left?: null | number
  estimated_cost?: null | number
  label?: null | string
  model: string
  name: string
  own_model: boolean
  retires?: null | string
  role: 'chosen' | 'fallback'
  score?: null | number
  slug?: null | string
  warnings: string[]
}

export type TenantDetail = {
  effective: { burgr_configured: boolean; goal: string; own_models: string }
  inference_points: InferencePoint[]
  models: CatalogModelOption[]
  policy: PolicyField[]
  tenant: { id: string; name: string }
  tenant_default: { fallbacks: ModelRef[]; model: ModelRef } | null
}

export type TenantListItem = { has_policy: boolean; id: string; name: string }

const tenantBase = `${base}/tenants`
const seg = (id: string) => encodeURIComponent(id)

export const getGatewayTenants = async (): Promise<{
  tenants: TenantListItem[]
}> => (await axiosV6.get<{ tenants: TenantListItem[] }>(tenantBase)).data

export const getGatewayTenant = async (id: string): Promise<TenantDetail> =>
  (await axiosV6.get<TenantDetail>(`${tenantBase}/${seg(id)}`)).data

export const runGatewaySample = async (
  id: string,
  agentSlug: string,
): Promise<SampleResult> =>
  (
    await axiosV6.post<SampleResult>(`${tenantBase}/${seg(id)}/sample`, {
      agent_slug: agentSlug,
    })
  ).data

export const setGatewayAgentModel = async (
  id: string,
  agentSlug: string,
  body: AgentModelBody,
): Promise<TenantDetail> =>
  (
    await axiosV6.put<TenantDetail>(
      `${tenantBase}/${seg(id)}/agents/${seg(agentSlug)}`,
      body,
    )
  ).data

export const setGatewayTenantDefault = async (
  id: string,
  body: AgentModelBody,
): Promise<TenantDetail> =>
  (await axiosV6.put<TenantDetail>(`${tenantBase}/${seg(id)}/default`, body))
    .data

export const setGatewayTenantPolicy = async (
  id: string,
  policy: Record<string, boolean | null | string>,
): Promise<TenantDetail> =>
  (
    await axiosV6.put<TenantDetail>(`${tenantBase}/${seg(id)}/policy`, {
      policy,
    })
  ).data

// ---- Agent Builder setup for one customer (starter agents, FTL rule books and price book) ----

export type FtlImportFile = {
  error?: null | string
  ok: boolean
  revision?: null | number
  rows_kept?: null | number
  warnings?: number
}

export type FtlImportResult = {
  issues: string[]
  published: boolean
  resources: Record<string, FtlImportFile>
}

export type StarterInstallResult = {
  installed: Array<{
    issues?: string[]
    slug: string
    state: string
    version: number
  }>
  skipped: Array<{ reason?: string; slug: string; version: number }>
}

export const installAgentBuilderStarters = async (
  id: string,
): Promise<StarterInstallResult> =>
  (
    await axiosV6.post<StarterInstallResult>(
      `${tenantBase}/${seg(id)}/agent-builder/starter-agents/install`,
      {},
    )
  ).data

/** `form` holds the files (rulebook, overrides, price_book), `embedder` and `publish`. Imports can take a minute. */
export const importAgentBuilderFtl = async (
  id: string,
  form: FormData,
): Promise<FtlImportResult> =>
  (
    await axiosV6.post<FtlImportResult>(
      `${tenantBase}/${seg(id)}/agent-builder/ftl-import`,
      form,
      // axiosV6's default is application/json, and axios then turns a FormData body into JSON (the API answers "Send a multipart
      // form"). Naming multipart/form-data keeps the FormData as is; the browser adds the boundary.
      { headers: { 'Content-Type': 'multipart/form-data' }, timeout: 300_000 },
    )
  ).data

// ---- Agent bundle install for one customer (an agent, its tables and rule documents, its number series) ----

export type BundleInstallBody = {
  apply: boolean
  /** The highest number already issued under a series name; replaces the scan of the customer's tickets. */
  highestNumbers?: Record<string, number>
  /** Also replace data and agents the customer changed (otherwise they are kept and reported). */
  overwriteTenantEdits?: boolean
}

export type BundleInstallResult = {
  agent: {
    action: string
    published_version?: null | number
    slug: string
    state: string
  }
  apply: boolean
  bundle: string
  checklist: {
    published_version: null | number
    rule_books: Record<string, null | number | undefined>
    tables: Record<string, null | number | undefined>
  }
  issues: string[]
  label: string
  number_series: BundleSeries[]
  resources: BundlePart[]
  summary: Record<string, number>
  warnings: string[]
}

export type BundlePart = {
  action: string
  error?: string
  kind: string
  name: string
  ok?: boolean
  revision?: number
  rows_active?: null | number
  rows_in_bundle?: number
  state: string
}

export type BundleSeries = {
  action?: string
  actual_format?: string
  format: string
  highest_found?: null | number
  highest_source?: string
  last_number?: null | number
  name: string
  note?: string
  start_at?: number
  state: string
}

/** Dry run (`apply: false`) says what each part would do and changes nothing; `apply: true` does it. Can take a minute. */
export const installAgentBundle = async (
  id: string,
  bundle: string,
  body: BundleInstallBody,
): Promise<BundleInstallResult> =>
  (
    await axiosV6.post<BundleInstallResult>(
      `${tenantBase}/${seg(id)}/agent-builder/bundles/${seg(bundle)}/install`,
      body,
      { timeout: 300_000 },
    )
  ).data

// ---- Tenants and models → Delete tenant (test tenants an email owns, with their paired App/Sandbox) ----

export type TenantDeletionKept = {
  environment: string
  id: string
  name: string
  owner: null | string
  reason: string
}

export type TenantDeletionPreview = {
  blockers: string[]
  delete: TenantDeletionTarget[]
  email: string
  kept: TenantDeletionKept[]
}

export type TenantDeletionReport = {
  containersDeleted: string[]
  containersNotFound: string[]
  databasesDropped: string[]
  email: string
  error: null | string
  licenseCustomersRemoved: number
  ok: boolean
  rows: { rows: number; table: string }[]
  subscriptionsCancelled: string[]
  tenants: TenantDeletionTarget[]
  warnings: string[]
}

export type TenantDeletionTarget = {
  createdAtUtc: string
  database: null | string
  environment: string
  hasStripeSubscription: boolean
  id: string
  name: string
  owner: null | string
  pairedOnly: boolean
  pairedTenantId: null | string
  users: number
}

export type TenantOwnerMatch = { email: string; tenants: number }

const deletionBase = '/admin/staff/tenant-deletion'

export const searchTenantOwners = async (
  search: string,
  limit?: number,
): Promise<TenantOwnerMatch[]> =>
  (
    await axiosV6.get<TenantOwnerMatch[]>(`${deletionBase}/owners`, {
      params: { limit, search },
    })
  ).data

export const previewTenantDeletion = async (
  email: string,
): Promise<TenantDeletionPreview> =>
  (
    await axiosV6.get<TenantDeletionPreview>(`${deletionBase}/preview`, {
      params: { email },
    })
  ).data

export const deleteTenants = async (body: {
  confirm: string
  email: string
  tenantIds: string[]
}): Promise<TenantDeletionReport> =>
  (await axiosV6.post<TenantDeletionReport>(`${deletionBase}/delete`, body))
    .data
