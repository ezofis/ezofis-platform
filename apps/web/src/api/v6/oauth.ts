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

export interface OAuthConsentDetails {
  blocked: null | { message: string }
  clientName: string
  email: string
  /** `live` or `sandbox`: the organization's environment (a Sandbox and its App can share a name). */
  environment: string
  organization: string
  redirectHost: string
  redirectIsLocal: boolean
  scopes: string[]
  toolsets: string[]
}

export interface OAuthDecision {
  decision: 'approve' | 'deny'
  acknowledgeNotice?: boolean
  grantedScope?: string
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
    { acknowledgeNotice, decision, grantedScope }: OAuthDecision,
  ): Promise<string> => {
    const { data } = await axiosV6.post('/oauth/consent', {
      ...params,
      acknowledge_notice: acknowledgeNotice,
      decision,
      granted_scope: grantedScope,
    })
    return String(data.redirect_url)
  },
  details: async (
    params: Record<string, string>,
  ): Promise<OAuthConsentDetails> => {
    const { data } = await axiosV6.post('/oauth/consent/details', params)
    return {
      blocked: data.blocked ?? null,
      clientName: data.client_name,
      email: data.email,
      environment: data.environment ?? '',
      organization: data.organization,
      redirectHost: data.redirect_host,
      redirectIsLocal: data.redirect_is_local === true,
      scopes: data.scopes ?? [],
      toolsets: data.toolsets ?? [],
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
