import type { AxiosInstance } from 'axios'

import { setHost } from '../host'
import { createAuthApi, parseLoginResult } from './auth'

describe('parseLoginResult', () => {
  it('reads a successful sign-in', () => {
    expect(parseLoginResult({ userId: 'u1', accessToken: 'jwt', tokenType: 'Bearer', expiresIn: 86400 })).toEqual({
      kind: 'success',
      userId: 'u1',
      accessToken: 'jwt',
      expiresIn: 86400,
    })
  })

  it('reads a two-factor challenge', () => {
    expect(
      parseLoginResult({ tempToken: 't', tenantId: 'x', userId: 'u1', expiresInSeconds: 300, method: 'Email OTP', message: 'Code sent' }),
    ).toEqual({ kind: 'twoFactor', tempToken: 't', method: 'Email OTP', message: 'Code sent' })
  })

  it('reads a password-setup answer', () => {
    expect(parseLoginResult({ tenantId: 'x', userId: 'u1', email: 'priya@example.com', shareToken: null })).toEqual({
      kind: 'passwordSetup',
    })
  })

  it('rejects anything else', () => {
    expect(() => parseLoginResult({})).toThrow("in a way the add-in doesn't understand")
  })
})

describe('login history', () => {
  afterEach(() => setHost('outlook'))

  function fakeApi() {
    const post = vi.fn().mockResolvedValue({ data: { userId: 'u1', accessToken: 'a.b.c', expiresIn: 60 } })
    return { post, api: { post } as unknown as AxiosInstance }
  }

  it('records Outlook sign-ins as OUTLOOK and Word sign-ins as WORD (Microsoft sign-in, the only one)', async () => {
    const { post, api } = fakeApi()
    await createAuthApi(api).microsoftLogin('t1', 'priya@example.com', 'id-token')
    setHost('word')
    await createAuthApi(api).microsoftLogin('t1', 'priya@example.com', 'id-token')
    expect(post.mock.calls.map((c) => [c[0], c[1].provider, c[1].loggedFrom])).toEqual([
      ['/auth/social/login', 'microsoft', 'OUTLOOK'],
      ['/auth/social/login', 'microsoft', 'WORD'],
    ])
  })

  it('has no password or other sign-in', () => {
    expect(Object.keys(createAuthApi(fakeApi().api)).sort()).toEqual(['lookupTenants', 'microsoftLogin'])
  })
})
