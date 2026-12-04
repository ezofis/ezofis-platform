import { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from 'axios'

import type { Session } from '../auth/session'
import { ApiError, createApiClient } from './client'

const session: Session = {
  accessToken: 'v6-token',
  expiresAt: Date.now() + 3_600_000,
  tenantId: '11111111-1111-1111-1111-111111111111',
  tenantName: 'Test Org',
  email: 'priya@example.com',
  userId: 'u1',
}

function clientWith(respond: (config: InternalAxiosRequestConfig) => unknown, current: Session | null, onUnauthorized = vi.fn()) {
  const seen: InternalAxiosRequestConfig[] = []
  const client = createApiClient({ baseURL: 'https://api.example.com/api', getSession: () => current, onUnauthorized })
  client.defaults.adapter = async (config) => {
    seen.push(config)
    const result = respond(config)
    if (result instanceof Error) throw result
    return { data: result, status: 200, statusText: 'OK', headers: {}, config }
  }
  return { client, seen, onUnauthorized }
}

function httpError(config: InternalAxiosRequestConfig, status: number, data: unknown): AxiosError {
  return new AxiosError('failed', 'ERR_BAD_RESPONSE', config, null, {
    data,
    status,
    statusText: '',
    headers: {},
    config: { ...config, headers: new AxiosHeaders() },
  })
}

describe('api client', () => {
  it('adds the bearer token and tenant to signed-in calls', async () => {
    const { client, seen } = clientWith(() => ({}), session)
    await client.get('/repositories')
    expect(seen[0].headers.get('Authorization')).toBe('Bearer v6-token')
    expect(seen[0].headers.get('X-Tenant-Id')).toBe(session.tenantId)
  })

  it('keeps a tenant header the call set itself (sign-in)', async () => {
    const { client, seen } = clientWith(() => ({}), null)
    await client.post('/auth/ezofis/login', {}, { headers: { 'X-Tenant-Id': 'chosen-tenant' } })
    expect(seen[0].headers.get('X-Tenant-Id')).toBe('chosen-tenant')
    expect(seen[0].headers.get('Authorization')).toBeUndefined()
  })

  it("passes on the API's own error message", async () => {
    const { client } = clientWith((c) => httpError(c, 400, { error: 'repositoryId is required.' }), session)
    await expect(client.get('/x')).rejects.toEqual(new ApiError('repositoryId is required.', 400))
  })

  it('prefers the message over the code in /api/files errors', async () => {
    const { client } = clientWith((c) => httpError(c, 404, { error: 'not_found', message: 'No such file.' }), session)
    await expect(client.post('/files/download-links')).rejects.toThrow('No such file.')
  })

  it('ends the session on a 401 for a signed-in call only', async () => {
    const signedIn = clientWith((c) => httpError(c, 401, {}), session)
    await expect(signedIn.client.get('/x')).rejects.toBeInstanceOf(ApiError)
    expect(signedIn.onUnauthorized).toHaveBeenCalledOnce()

    const signingIn = clientWith((c) => httpError(c, 401, { error: 'Invalid email or password.' }), null)
    await expect(signingIn.client.post('/auth/ezofis/login')).rejects.toThrow('Invalid email or password.')
    expect(signingIn.onUnauthorized).not.toHaveBeenCalled()
  })

  it('explains a network failure in plain words', async () => {
    const { client } = clientWith((c) => new AxiosError('Network Error', 'ERR_NETWORK', c), session)
    await expect(client.get('/x')).rejects.toThrow('EZOFIS could not be reached')
  })
})
