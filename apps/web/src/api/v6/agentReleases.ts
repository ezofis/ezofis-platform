import { axiosV6 } from '../axios'

export interface AgentReleaseRun {
  actions: Record<string, number>
  apply: boolean
  failed: number
  results: AgentReleaseTenantResult[]
  sourceSlug: string
  targetSlug: string
  tenants: number
  unknownTenantIds: string[]
  version: null | number
}

export interface AgentReleaseRunBody {
  apply: boolean
  sourceSlug: string
  targetSlug: string
  /** The description clients read (empty = the source agent's own). */
  description?: string
  name?: string
  overwriteTenantEdits?: boolean
  version?: number
  onlyTenantIds?: string
}

export interface AgentReleasesInfo {
  releases: CurrentRelease[]
  /** Null when no release source tenant is configured: releases are off. */
  sourceTenantId: null | string
}

export interface AgentReleaseTenantResult {
  error: null | string
  result: null | ReleaseInstallAnswer
  status: number
  tenantId: string
  tenantName: null | string
}

export interface AgentReleaseTenantStatus {
  agents: null | ReleasedAgent[]
  error: null | string
  tenantId: string
  tenantName: null | string
}

/** One agent the EZOFIS tenant has released to clients (contracts/agent-builder/releases-api.md). */
export interface CurrentRelease {
  name: string
  source_slug: string
  target_slug: string
  version: number
  description?: string
  released_at?: string
  released_by?: string
}

export interface ReleasedAgent {
  matches_release: boolean
  name: string
  published_version: null | number
  release: {
    released_at?: string
    released_by?: string
    source_slug?: string
    source_version?: number
  }
  slug: string
  status: string
}

/** The agents service's answer for one client (`releases/install`). */
export interface ReleaseInstallAnswer {
  action?: string
  issues?: string[]
  published_version?: null | number
  released_version?: null | number
  state?: string
  warnings?: string[]
}

const base = '/admin/agent-releases'

export const getAgentReleases = async (): Promise<AgentReleasesInfo> => {
  const { data } = await axiosV6.get<AgentReleasesInfo>(base)
  return {
    releases: data?.releases ?? [],
    sourceTenantId: data?.sourceTenantId ?? null,
  }
}

export const runAgentRelease = async (
  body: AgentReleaseRunBody,
): Promise<AgentReleaseRun> =>
  (await axiosV6.post<AgentReleaseRun>(`${base}/run`, body)).data

export const getAgentReleaseStatus = async (): Promise<
  AgentReleaseTenantStatus[]
> =>
  (await axiosV6.get<{ tenants: AgentReleaseTenantStatus[] }>(`${base}/status`))
    .data?.tenants ?? []

/** An active tenant, for the page's pickers (`GET /admin/agent-releases/tenants`). */
export interface AgentReleaseTenant {
  /** False for the source tenant and for tenants without Agent Builder. */
  canReceive: boolean
  id: string
  isSource: boolean
  name: null | string
  /** The owner's email (who signed up). */
  email?: null | string
  /** `live` (the App) or `sandbox`. */
  environment?: string
}

export const getAgentReleaseTenants = async (): Promise<AgentReleaseTenant[]> =>
  (await axiosV6.get<{ tenants: AgentReleaseTenant[] }>(`${base}/tenants`)).data
    ?.tenants ?? []
