import { axiosV6 } from '../axios'

/**
 * OAuth browser sign-in for MCP (design 4.6): the consent page and "Connected
 * apps". The API answers 404 on all of these while OAuth is off.
 */

export interface OAuthConnection {
  createdAt: string
  expiresAt: string
  id: string
  lastUsedAt: null | string
  name: string
  scope: string
}

export interface OAuthConsentDetails extends Omit<
  OAuthConsentEnvironment,
  'tenantId'
> {
  clientName: string
  /** The one chosen at first: the Sandbox when it can be used. */
  defaultTenantId: string
  email: string
  /** The signed-in organization first; two when it has a paired App or Sandbox the person belongs to. */
  environments: OAuthConsentEnvironment[]
  redirectHost: string
  redirectIsLocal: boolean
}

/** One organization the app can be connected to: the signed-in one, or its paired App or Sandbox. */
export interface OAuthConsentEnvironment {
  blocked: null | { message: string }
  /** `live` or `sandbox`: the organization's environment (a Sandbox and its App can share a name). */
  environment: string
  organization: string
  scopes: string[]
  /** Empty for the signed-in organization when the API sends no choice. */
  tenantId: string
  toolsets: string[]
}

export interface OAuthDecision {
  decision: 'approve' | 'deny'
  acknowledgeNotice?: boolean
  grantedScope?: string
  /** The chosen organization; left out for the signed-in one. */
  tenantId?: string
}

const PARAMS = [
  'response_type',
  'client_id',
  'redirect_uri',
  'code_challenge',
  'code_challenge_method',
  'scope',
  'resource',
  'state',
] as const

/** The authorization request as the client put it in the address; nothing else is sent on. */
export const authorizeParams = (query: string): Record<string, string> => {
  const search = new URLSearchParams(query)
  return Object.fromEntries(
    PARAMS.flatMap((name) => {
      const value = search.get(name)
      return value === null ? [] : [[name, value]]
    }),
  )
}

export const oauthApi = {
  decide: async (
    params: Record<string, string>,
    { acknowledgeNotice, decision, grantedScope, tenantId }: OAuthDecision,
  ): Promise<string> => {
    const { data } = await axiosV6.post('/oauth/consent', {
      ...params,
      acknowledge_notice: acknowledgeNotice,
      decision,
      granted_scope: grantedScope,
      tenant_id: tenantId || undefined,
    })
    return String(data.redirect_url)
  },
  details: async (
    params: Record<string, string>,
  ): Promise<OAuthConsentDetails> => {
    const { data } = await axiosV6.post('/oauth/consent/details', params)
    const option = (o: Record<string, unknown>): OAuthConsentEnvironment => ({
      blocked: (o.blocked as OAuthConsentEnvironment['blocked']) ?? null,
      environment: String(o.environment ?? ''),
      organization: String(o.organization ?? ''),
      scopes: (o.scopes as string[] | undefined) ?? [],
      tenantId: String(o.tenant_id ?? ''),
      toolsets: (o.toolsets as string[] | undefined) ?? [],
    })
    const own = option(data)
    const environments: OAuthConsentEnvironment[] = Array.isArray(
      data.environments,
    )
      ? data.environments.map(option)
      : [own]
    return {
      ...own,
      clientName: data.client_name,
      defaultTenantId: String(data.default_tenant_id ?? ''),
      email: data.email,
      environments: environments.length ? environments : [own],
      redirectHost: data.redirect_host,
      redirectIsLocal: data.redirect_is_local === true,
    }
  },
  disconnect: async (id: string): Promise<void> => {
    await axiosV6.delete(`/oauth/connections/${encodeURIComponent(id)}`)
  },
  listConnections: async (): Promise<OAuthConnection[]> => {
    const { data } = await axiosV6.get('/oauth/connections')
    return (data.connections ?? []).map((c: Record<string, string>) => ({
      createdAt: c.created_at,
      expiresAt: c.expires_at,
      id: c.id,
      lastUsedAt: c.last_used_at ?? null,
      name: c.name,
      scope: c.scope,
    }))
  },
}
