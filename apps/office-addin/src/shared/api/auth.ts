import type { AxiosInstance } from 'axios'

import { config } from '../config'
import { api as defaultApi } from './client'

/** One organisation the email belongs to (`GET /api/auth/tenants`). */
export interface Tenant {
  tenantId: string
  name: string
  role: string
}

export interface TenantLookup {
  tenants: Tenant[]
  requiresOrgSelection: boolean
}

export type LoginOutcome =
  | { kind: 'success'; userId: string; accessToken: string; expiresIn: number }
  | { kind: 'twoFactor'; tempToken: string; method: string; message: string | null }
  | { kind: 'passwordSetup' }

/** The API returns one of LoginSuccess, LoginRequiresTwoFactor or LoginRequiresPasswordSetup, told apart by their fields. */
export function parseLoginResult(data: unknown): LoginOutcome {
  const d = (data ?? {}) as Record<string, unknown>
  if (typeof d.accessToken === 'string' && d.accessToken) {
    return {
      kind: 'success',
      userId: String(d.userId ?? ''),
      accessToken: d.accessToken,
      expiresIn: typeof d.expiresIn === 'number' ? d.expiresIn : 86_400,
    }
  }
  if (typeof d.tempToken === 'string' && d.tempToken) {
    return {
      kind: 'twoFactor',
      tempToken: d.tempToken,
      method: typeof d.method === 'string' ? d.method : 'Authenticator OTP',
      message: typeof d.message === 'string' ? d.message : null,
    }
  }
  if (typeof d.userId === 'string' && typeof d.email === 'string') return { kind: 'passwordSetup' }
  throw new Error('Unexpected sign-in response from EZOFIS.')
}

export function createAuthApi(api: AxiosInstance = defaultApi) {
  const tenantHeader = (tenantId: string) => ({ headers: { 'X-Tenant-Id': tenantId } })

  return {
    /** Which organisations does this email belong to? No sign-in needed. */
    async lookupTenants(email: string): Promise<TenantLookup> {
      const { data } = await api.get('/auth/tenants', { params: { email } })
      return { tenants: data?.tenants ?? [], requiresOrgSelection: Boolean(data?.requiresOrgSelection) }
    },

    async passwordLogin(tenantId: string, email: string, password: string): Promise<LoginOutcome> {
      const { data } = await api.post(
        '/auth/ezofis/login',
        { email, password, loggedFrom: config.loggedFrom },
        tenantHeader(tenantId),
      )
      return parseLoginResult(data)
    },

    /** The server checks the Microsoft ID token itself (signature, audience, email); the email alone proves nothing. */
    async microsoftLogin(tenantId: string, email: string, idToken: string): Promise<LoginOutcome> {
      const { data } = await api.post(
        '/auth/social/login',
        { email, provider: 'microsoft', idToken, loggedFrom: config.loggedFrom },
        tenantHeader(tenantId),
      )
      return parseLoginResult(data)
    },

    async completeTwoFactor(tenantId: string, tempToken: string, code: string): Promise<LoginOutcome> {
      const { data } = await api.post('/auth/2fa/complete', { tempToken, code }, tenantHeader(tenantId))
      return parseLoginResult(data)
    },
  }
}

export const authApi = createAuthApi()
