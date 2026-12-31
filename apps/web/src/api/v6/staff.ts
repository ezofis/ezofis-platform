import type { EffectiveModel, ModelChoice } from './agentModel'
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
  own_model_calls?: number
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

// ---- Agent Builder setup for one customer (starter agents) ----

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

// ---- Agent Builder: one model per agent (contracts/agent-builder/agent-model-api.md, section 4) ----

export type AgentModelsView = {
  agents: StaffAgentModel[]
  /** What the customer's admins may choose from; empty = only staff change models. */
  allowed_model_ids: string[]
  default: EffectiveModel
  models: ModelChoice[]
  /** The customer's own model (Settings). When set, every agent uses it. */
  own_model: null | string
}

export type StaffAgentModel = {
  chosen: ModelChoice | null
  copy_of: null | string
  effective: EffectiveModel
  name: string
  slug: string
  status: string
}

const agentBuilderBase = (id: string) =>
  `${tenantBase}/${seg(id)}/agent-builder`

export const getAgentBuilderModels = async (
  id: string,
): Promise<AgentModelsView> =>
  (await axiosV6.get<AgentModelsView>(`${agentBuilderBase(id)}/agent-models`))
    .data

/** `null` puts the agent back on the default. */
export const setAgentBuilderModel = async (
  id: string,
  agentSlug: string,
  modelId: null | string,
): Promise<AgentModelsView> =>
  (
    await axiosV6.put<AgentModelsView>(
      `${agentBuilderBase(id)}/agent-models/${seg(agentSlug)}`,
      { model_id: modelId },
    )
  ).data

export const setAgentBuilderAllowedModels = async (
  id: string,
  modelIds: string[],
): Promise<AgentModelsView> =>
  (
    await axiosV6.put<AgentModelsView>(
      `${agentBuilderBase(id)}/allowed-models`,
      { model_ids: modelIds },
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
  /** Audit & Logs database shared by the App and its Sandbox; dropped with them. */
  logDatabase?: null | string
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

export type DeletableTenant = {
  createdAtUtc: string
  environment: string
  id: string
  name: string
  owner: null | string
  protected: boolean
  users: number
}

export type TenantListPage = {
  items: DeletableTenant[]
  page: number
  pageSize: number
  total: number
}

/** Tenants, newest first, one page at a time; search by name, owner email or tenant id. */
export const listTenantsForDeletion = async (params: {
  page: number
  pageSize: number
  search: string
}): Promise<TenantListPage> =>
  (await axiosV6.get<TenantListPage>(`${deletionBase}/tenants`, { params }))
    .data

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

// ---- Tenants → every customer tenant, with filters; suspend / resume ----

export type StaffTenantPage = {
  items: StaffTenantRow[]
  page: number
  pageSize: number
  total: number
}

export type StaffTenantRow = {
  active: boolean
  createdAtUtc: string
  environment: string
  id: string
  name: string
  owner: null | string
  protected: boolean
  /** trial | paid | expired */
  subscription: string
  users: number
}

const staffTenantsBase = '/admin/staff/tenants'

export const listStaffTenants = async (params: {
  environment?: string
  page: number
  pageSize: number
  search?: string
  status?: string
}): Promise<StaffTenantPage> =>
  (await axiosV6.get<StaffTenantPage>(staffTenantsBase, { params })).data

export const setStaffTenantActive = async (
  id: string,
  active: boolean,
): Promise<StaffTenantRow> =>
  (
    await axiosV6.post<StaffTenantRow>(
      `${staffTenantsBase}/${seg(id)}/${active ? 'resume' : 'suspend'}`,
    )
  ).data

export type NewStaffTenantBody = {
  createSandbox: boolean
  firstName?: string
  lastName?: string
  licenseType: number
  name: string
  ownerEmail: string
  /** The owner's first password: sent once, never returned. */
  password: string
}

export type StaffTenantCreated = {
  environment: string
  id: string
  name: string
  owner: string
  sandboxNote: null | string
  sandboxStarted: boolean
}

export const createStaffTenant = async (
  body: NewStaffTenantBody,
): Promise<StaffTenantCreated> =>
  (await axiosV6.post<StaffTenantCreated>(staffTenantsBase, body)).data

// ---- Master models: the model catalog, provider keys (stored encrypted, never returned) and a connection test ----

export type GatewayModel = {
  api_base: string
  api_key_last4: null | string
  api_style: string
  capabilities: string[]
  enabled: boolean
  has_api_key: boolean
  id: string
  key_encrypted: boolean
  label: string
  model: string
  provider: string
  slug: string
}

export type GatewayModelBody = {
  api_base?: string
  /** Sent once; an empty value keeps the saved key. Never returned. */
  api_key?: string
  capabilities?: string[]
  enabled?: boolean
  label?: string
  model?: string
  slug?: string
}

export type GatewayModels = {
  keys: { can_encrypt: boolean; keys: number; plain: number }
  models: GatewayModel[]
  providers: { models: number; provider: string; with_key: number }[]
}

export type GatewayTestResult = {
  kind: string
  message: string
  ms: number
  ok: boolean
}

const modelsBase = `${base}/models`

export const listGatewayModels = async (): Promise<GatewayModels> =>
  (await axiosV6.get<GatewayModels>(modelsBase)).data

export const addGatewayModel = async (
  body: GatewayModelBody,
): Promise<{ model: GatewayModel }> =>
  (await axiosV6.post<{ model: GatewayModel }>(modelsBase, body)).data

export const editGatewayModel = async (
  id: string,
  body: GatewayModelBody,
): Promise<{ model: GatewayModel }> =>
  (
    await axiosV6.patch<{ model: GatewayModel }>(
      `${modelsBase}/${encodeURIComponent(id)}`,
      body,
    )
  ).data

export const removeGatewayModel = async (id: string): Promise<void> => {
  await axiosV6.delete(`${modelsBase}/${encodeURIComponent(id)}`)
}

export const setGatewayProviderKey = async (
  provider: string,
  apiKey: string,
): Promise<{ models: number; provider: string }> =>
  (
    await axiosV6.put<{ models: number; provider: string }>(
      `${modelsBase}/providers/${encodeURIComponent(provider)}/key`,
      { api_key: apiKey },
    )
  ).data

export const encryptGatewayKeys = async (): Promise<{ encrypted: number }> =>
  (await axiosV6.post<{ encrypted: number }>(`${modelsBase}/keys/encrypt`, {}))
    .data

export const testGatewayModel = async (
  id: string,
): Promise<GatewayTestResult> =>
  (
    await axiosV6.post<GatewayTestResult>(
      `${modelsBase}/${encodeURIComponent(id)}/test`,
      {},
    )
  ).data

// ---- System defaults: the model and two fallbacks of each inference point when a customer sets nothing ----

export type SystemDefaultBody = {
  fallback2_model_id: null | string
  fallback_model_id: null | string
  model_id: null | string
}

export type SystemDefaultPoint = {
  configured: boolean
  description: null | string
  fallback2_model_id: null | string
  fallback_model_id: null | string
  model_id: null | string
  name: null | string
  settings_default: string
  slug: string
}

export type SystemDefaults = {
  models: {
    enabled: boolean
    has_api_key: boolean
    id: string
    label: string
    model: string
  }[]
  points: SystemDefaultPoint[]
}

const defaultsBase = `${base}/system-defaults`

export const getSystemDefaults = async (): Promise<SystemDefaults> =>
  (await axiosV6.get<SystemDefaults>(defaultsBase)).data

export const setSystemDefault = async (
  slug: string,
  body: SystemDefaultBody,
): Promise<void> => {
  await axiosV6.put(`${defaultsBase}/${encodeURIComponent(slug)}`, body)
}

export const setGatewayModelOrder = async (ids: string[]): Promise<void> => {
  await axiosV6.put(`${modelsBase}/order`, { ids })
}

// ---- Our own models: the models we host ourselves ----

export type OwnModel = {
  address: string
  api_base: string
  custom: boolean
  enabled: boolean
  entry: string
  has_key: boolean
  id: string
  model: string
}

export type OwnModelBody = {
  api_base?: string
  api_key?: string
  enabled?: boolean
  model?: string
  name?: string
}

const ownBase = `${base}/own-models`

export const listOwnModels = async (): Promise<{
  can_store_key: boolean
  models: OwnModel[]
}> =>
  (await axiosV6.get<{ can_store_key: boolean; models: OwnModel[] }>(ownBase))
    .data

export const addOwnModel = async (body: OwnModelBody): Promise<void> => {
  await axiosV6.post(ownBase, body)
}

export const editOwnModel = async (
  id: string,
  body: OwnModelBody,
): Promise<void> => {
  await axiosV6.patch(`${ownBase}/${encodeURIComponent(id)}`, body)
}

export const removeOwnModel = async (id: string): Promise<void> => {
  await axiosV6.delete(`${ownBase}/${encodeURIComponent(id)}`)
}

export const testOwnModel = async (id: string): Promise<GatewayTestResult> =>
  (
    await axiosV6.post<GatewayTestResult>(
      `${ownBase}/${encodeURIComponent(id)}/test`,
      {},
    )
  ).data

export type TenantAgent = {
  name: string
  slug: string
  status: string
  updated_at: null | string
}

export type TenantByoModel = {
  deployment: string
  enabled: boolean
  endpoint: string
  has_key: boolean
  id: string
  is_default: boolean
  key_hint: null | string
  label: string
  last_test_at: null | string
  last_test_ok: boolean | null
  provider: string
}

/** The models a customer added themselves in Agent Builder. Keys are never returned. */
export const listTenantByoModels = async (
  tenantId: string,
): Promise<{ models: TenantByoModel[] }> =>
  (
    await axiosV6.get<{ models: TenantByoModel[] }>(
      `${tenantBase}/${seg(tenantId)}/agent-builder/byo-models`,
    )
  ).data

export const listTenantAgents = async (
  tenantId: string,
): Promise<{ agents: TenantAgent[] }> =>
  (
    await axiosV6.get<{ agents: TenantAgent[] }>(
      `${tenantBase}/${seg(tenantId)}/agent-builder/agents`,
    )
  ).data
