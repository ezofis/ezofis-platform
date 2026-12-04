import { clearSession, displayName, isExpired, loadSession, saveSession, type Session } from './session'

const base: Session = {
  accessToken: 'header.payload.signature',
  expiresAt: 1_000_000,
  tenantId: '11111111-1111-1111-1111-111111111111',
  tenantName: 'Test Org',
  email: 'priya@example.com',
  userId: '22222222-2222-2222-2222-222222222222',
}

function token(claims: object): string {
  const b64 = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `${b64('{"alg":"HS256"}')}.${b64(unescape(encodeURIComponent(JSON.stringify(claims))))}.sig`
}

describe('session', () => {
  beforeEach(() => window.localStorage.clear())

  it('round-trips a valid session', () => {
    saveSession(base)
    expect(loadSession(window.localStorage, 0)).toEqual(base)
  })

  it('treats a token within a minute of expiry as expired, and drops it', () => {
    saveSession(base)
    expect(isExpired(base, base.expiresAt - 30_000)).toBe(true)
    expect(loadSession(window.localStorage, base.expiresAt - 30_000)).toBeNull()
    expect(window.localStorage.length).toBe(0)
  })

  it('drops unreadable stored data', () => {
    window.localStorage.setItem('ezofis.outlook.session', '{not json')
    expect(loadSession()).toBeNull()
  })

  it('clears the session', () => {
    saveSession(base)
    clearSession()
    expect(loadSession(window.localStorage, 0)).toBeNull()
  })

  it('reads the display name from the token, including non-ASCII names', () => {
    expect(displayName(token({ name: 'Zoë Ahmed' }))).toBe('Zoë Ahmed')
    expect(displayName(token({ sub: 'x' }))).toBeNull()
    expect(displayName('not-a-token')).toBeNull()
  })
})
