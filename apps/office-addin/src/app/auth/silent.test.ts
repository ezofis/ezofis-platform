import { ApiError } from '../api/client'
import { setHost } from '../host'
import { SilentSignInError, pickTenant, signInSilently, type SilentDeps } from './silent'

const tenants = [
  { tenantId: 't1', name: 'Contoso (test)', role: 'User' },
  { tenantId: 't2', name: 'Northwind (test)', role: 'User' },
]

function deps(over: Partial<SilentDeps> = {}): Partial<SilentDeps> {
  return {
    officeEmail: () => 'priya@example.com',
    canUseMicrosoft: () => true,
    microsoft: vi.fn().mockResolvedValue({ email: 'priya@example.com', idToken: 'id.token' }),
    api: {
      lookupTenants: vi.fn().mockResolvedValue({ tenants, requiresOrgSelection: true }),
      microsoftLogin: vi.fn().mockResolvedValue({ kind: 'success', userId: 'u1', accessToken: 'ez.jwt', expiresIn: 3600 }),
    },
    ...over,
  }
}

describe('silent sign-in (Outlook)', () => {
  beforeEach(() => {
    setHost('outlook')
    window.localStorage.clear()
  })

  it('signs in with the Outlook account, no prompt, into the first organisation, and remembers it', async () => {
    const d = deps()
    const session = await signInSilently(false, d)
    expect(d.microsoft).toHaveBeenCalledWith('priya@example.com', false)
    expect(session).toMatchObject({ tenantId: 't1', tenantName: 'Contoso (test)', email: 'priya@example.com', accessToken: 'ez.jwt' })
    expect(window.localStorage.getItem('ezofis.outlook.tenant')).toBe('t1')
  })

  it('uses the organisation used last on this computer', async () => {
    window.localStorage.setItem('ezofis.outlook.tenant', 't2')
    expect((await signInSilently(false, deps())).tenantId).toBe('t2')
    expect(pickTenant(tenants, 'gone')?.tenantId).toBe('t1')
    expect(pickTenant([], null)).toBeNull()
  })

  it('asks for Retry when Outlook needs consent first; Retry may open Microsoft’s window', async () => {
    const microsoft = vi.fn().mockRejectedValue(new Error('interaction_required'))
    await expect(signInSilently(false, deps({ microsoft }))).rejects.toThrow(/Press Retry/)
    await expect(signInSilently(true, deps({ microsoft }))).rejects.toThrow(/administrator/)
    expect(microsoft).toHaveBeenLastCalledWith('priya@example.com', true)
  })

  it('never asks for a code or a password: those end as a message', async () => {
    const twoFactor = deps({
      api: {
        lookupTenants: vi.fn().mockResolvedValue({ tenants, requiresOrgSelection: false }),
        microsoftLogin: vi.fn().mockResolvedValue({ kind: 'twoFactor', tempToken: 'x', method: 'totp', message: null }),
      },
    })
    await expect(signInSilently(false, twoFactor)).rejects.toThrow(/verification code/)
    const none = deps({ api: { lookupTenants: vi.fn().mockResolvedValue({ tenants: [], requiresOrgSelection: false }), microsoftLogin: vi.fn() } })
    await expect(signInSilently(false, none)).rejects.toThrow(/isn't part of an EZOFIS organisation/)
  })

  it('passes the API’s own message on, and explains when Microsoft sign-in cannot work here', async () => {
    const failing = deps({
      api: { lookupTenants: vi.fn().mockResolvedValue({ tenants, requiresOrgSelection: false }), microsoftLogin: vi.fn().mockRejectedValue(new ApiError('Your account is locked.', 403)) },
    })
    await expect(signInSilently(false, failing)).rejects.toThrow('Your account is locked.')
    await expect(signInSilently(false, deps({ canUseMicrosoft: () => false }))).rejects.toBeInstanceOf(SilentSignInError)
  })

  describe('more than one organisation', () => {
    const ok = { kind: 'success', userId: 'u2', accessToken: 'ez.jwt', expiresIn: 3600 }
    const password = new ApiError('You should login with password.', 401)

    it('skips an organisation where the account signs in with a password, and uses the one that accepts Microsoft', async () => {
      const microsoftLogin = vi.fn().mockRejectedValueOnce(password).mockResolvedValueOnce(ok)
      const session = await signInSilently(false, deps({ api: { lookupTenants: vi.fn().mockResolvedValue({ tenants, requiresOrgSelection: true }), microsoftLogin } }))
      expect(microsoftLogin.mock.calls.map((c) => c[0])).toEqual(['t1', 't2'])
      expect(session).toMatchObject({ tenantId: 't2', tenantName: 'Northwind (test)' })
      // Next time it starts with the organisation that worked.
      expect(window.localStorage.getItem('ezofis.outlook.tenant')).toBe('t2')
    })

    it('tries the organisation used last on this computer first', async () => {
      window.localStorage.setItem('ezofis.outlook.tenant', 't2')
      const microsoftLogin = vi.fn().mockResolvedValue(ok)
      await signInSilently(false, deps({ api: { lookupTenants: vi.fn().mockResolvedValue({ tenants, requiresOrgSelection: true }), microsoftLogin } }))
      expect(microsoftLogin.mock.calls.map((c) => c[0])).toEqual(['t2'])
    })

    it('says so when no organisation accepts Microsoft sign-in (different reasons), or gives the one shared reason', async () => {
      const lookupTenants = vi.fn().mockResolvedValue({ tenants, requiresOrgSelection: true })
      const same = signInSilently(false, deps({ api: { lookupTenants, microsoftLogin: vi.fn().mockRejectedValue(password) } }))
      await expect(same).rejects.toThrow(/set to sign in with a password|login with password/)
      const microsoftLogin = vi.fn().mockRejectedValueOnce(password).mockRejectedValueOnce(new ApiError('No account found for this email.', 401))
      const run = signInSilently(false, deps({ api: { lookupTenants: vi.fn().mockResolvedValue({ tenants, requiresOrgSelection: true }), microsoftLogin } }))
      await expect(run).rejects.toThrow('None of your 2 EZOFIS organisations accepts Microsoft sign-in for priya@example.com')
      expect(microsoftLogin).toHaveBeenCalledTimes(2)
    })

    it('stops at a problem that is not about the organisation (no connection, server error) instead of trying the next', async () => {
      const microsoftLogin = vi.fn().mockRejectedValue(new ApiError('EZOFIS had a problem on its side (error 500).', 500))
      const run = signInSilently(false, deps({ api: { lookupTenants: vi.fn().mockResolvedValue({ tenants, requiresOrgSelection: true }), microsoftLogin } }))
      await expect(run).rejects.toThrow('error 500')
      expect(microsoftLogin).toHaveBeenCalledTimes(1)
    })
  })
})

describe('silent sign-in: organisations', () => {
  beforeEach(() => {
    setHost('outlook')
    window.localStorage.clear()
  })

  it('returns the account\'s organisations in the session, for the switcher', async () => {
    const session = await signInSilently(false, deps())
    expect(session.tenants).toEqual([
      { tenantId: 't1', name: 'Contoso (test)' },
      { tenantId: 't2', name: 'Northwind (test)' },
    ])
  })

  it('asked for one organisation (the switcher), tries only that one and remembers it', async () => {
    const d = deps()
    const session = await signInSilently(true, d, { tenantId: 't2' })
    expect(session).toMatchObject({ tenantId: 't2', tenantName: 'Northwind (test)' })
    expect(d.api!.microsoftLogin).toHaveBeenCalledTimes(1)
    expect(d.api!.microsoftLogin).toHaveBeenCalledWith('t2', 'priya@example.com', 'id.token')
    expect(session.tenants).toHaveLength(2)
    expect(window.localStorage.getItem('ezofis.outlook.tenant')).toBe('t2')
  })

  it('does not fall back to another organisation when the one asked for refuses: it says so naming it', async () => {
    const d = deps({
      api: {
        lookupTenants: vi.fn().mockResolvedValue({ tenants, requiresOrgSelection: true }),
        microsoftLogin: vi.fn().mockRejectedValue(new ApiError('refused', 401)),
      },
    })
    await expect(signInSilently(true, d, { tenantId: 't2' })).rejects.toThrow(/Northwind \(test\) doesn't accept Microsoft sign-in for priya@example.com/)
    expect(d.api!.microsoftLogin).toHaveBeenCalledTimes(1)
    expect(window.localStorage.getItem('ezofis.outlook.tenant')).toBeNull()
  })

  it('says the account is not in the organisation when it is not in the list any more', async () => {
    await expect(signInSilently(true, deps(), { tenantId: 'gone' })).rejects.toThrow("Your account isn't part of that organisation any more.")
  })
})
