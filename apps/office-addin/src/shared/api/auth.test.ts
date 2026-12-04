import { parseLoginResult } from './auth'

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
    expect(() => parseLoginResult({})).toThrow('Unexpected sign-in response')
  })
})
