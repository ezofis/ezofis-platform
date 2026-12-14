import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  loginClassic,
  toClassicMfaChallenge,
  verifyClassicMfa,
} from './classicAuth'
import { lookupLoginDirectories } from './loginDirectories'

const { request } = vi.hoisted(() => ({ request: vi.fn() }))
const { create } = vi.hoisted(() => ({ create: vi.fn() }))
const { getTenants } = vi.hoisted(() => ({ getTenants: vi.fn() }))

vi.mock('axios', () => ({
  default: {
    create: create.mockReturnValue(request),
    isAxiosError: (e: { isAxiosError?: boolean }) => e?.isAxiosError === true,
  },
}))
vi.mock('@/api/v6/auth', () => ({ authApiV6: { getTenants } }))
vi.mock('@/lib/classic-gateway', () => ({
  isClassicGatewayEnabled: () => true,
  isClassicIdentity: (value: unknown) => Boolean(value),
  getV5ApiBaseUrl: () => '/v5-api/api',
}))

const payload = { email: 'user@example.com', password: 'x' }
const refuse = (status: number, data?: unknown) =>
  request.mockRejectedValueOnce({
    isAxiosError: true,
    response: { data, status },
  })

beforeEach(() => {
  request.mockReset()
  create.mockClear()
  getTenants.mockReset().mockResolvedValue({ data: { tenants: [] }, error: '' })
})

describe('Classic sign-in errors', () => {
  it('keeps the reason Classic gives', async () => {
    refuse(401, 'You should login with Microsoft')
    expect(await loginClassic(payload, 902)).toMatchObject({
      error: 'You should login with Microsoft',
      status: 401,
    })
  })

  it('does not show a gateway error page as the message', async () => {
    refuse(502, '<html><body>502 Bad Gateway</body></html>')
    expect((await loginClassic(payload, 902)).error).toBe('error logging in')
  })

  it('says so when Classic does not answer', async () => {
    request.mockRejectedValueOnce({ isAxiosError: true })
    expect((await loginClassic(payload, 902)).error).toMatch(/Unable to reach/)
  })

  it('waits longer for a chosen account than for the first lookup', async () => {
    refuse(401, 'no')
    refuse(401, 'no')
    await loginClassic(payload)
    await loginClassic(payload, 902)
    const [lookup, account] = create.mock.calls.map(
      ([config]) => config.timeout,
    )
    expect(lookup).toBeGreaterThan(4000)
    expect(account).toBeGreaterThan(lookup)
  })
})

describe('choosing between Classic accounts', () => {
  it("keeps the person's email, not the workspace contact's", async () => {
    refuse(300, [
      { email: 'contact@other.example.com', id: 902, name: 'Other' },
      { email: 'user@example.com', id: 901, name: 'Admin' },
    ])
    const { accounts } = await lookupLoginDirectories(payload)
    expect(accounts.map(({ email, value }) => [email, value])).toEqual([
      ['user@example.com', 902],
      ['user@example.com', 901],
    ])
  })
})

describe('classicRefusal', () => {
  it('reports the reason for a Classic-only account', async () => {
    refuse(401, 'You should login with Microsoft')
    expect((await lookupLoginDirectories(payload)).classicRefusal).toBe(
      'You should login with Microsoft',
    )
  })

  it.each([
    ['does not answer', { isAxiosError: true }],
    ['is down', { isAxiosError: true, response: { status: 503 } }],
  ])('tells when Classic %s', async (_, failure) => {
    request.mockRejectedValue(failure)
    expect((await lookupLoginDirectories(payload)).classicRefusal).toBeTruthy()

    getTenants.mockResolvedValueOnce({
      data: { tenants: [{ name: 'A', tenantId: 'a' }] },
      error: '',
    })
    const withV6 = await lookupLoginDirectories(payload)
    expect(withV6.accounts).toHaveLength(1)
    expect(withV6.classicUnavailable).toBe(true)
  })

  it('offers Classic as a version when it knows the email but wants another way in', async () => {
    getTenants.mockResolvedValueOnce({
      data: { tenants: [{ name: 'A', tenantId: 'a' }] },
      error: '',
    })
    refuse(401, 'You should login with password')
    const result = await lookupLoginDirectories(payload)
    expect(result.accounts.map((account) => account.product)).toEqual([
      'v6',
      'v5',
    ])
  })

  it('does not offer Classic for a plain wrong password', async () => {
    getTenants.mockResolvedValueOnce({
      data: { tenants: [{ name: 'A', tenantId: 'a' }] },
      error: '',
    })
    refuse(401, 'invalid password')
    const result = await lookupLoginDirectories(payload)
    expect(result.accounts.map((account) => account.product)).toEqual(['v6'])
  })

  it('is left out when Classic does not know the email', async () => {
    refuse(404)
    expect(
      (await lookupLoginDirectories(payload)).classicRefusal,
    ).toBeUndefined()
  })

  it('is left out when V6 has the account or could not answer', async () => {
    getTenants.mockResolvedValueOnce({
      data: { tenants: [{ name: 'A', tenantId: 'a' }] },
      error: '',
    })
    refuse(401, 'no')
    const known = await lookupLoginDirectories(payload)
    expect(known.accounts).toHaveLength(1)
    expect(known.classicRefusal).toBeUndefined()
    expect(known.classicUnavailable).toBe(false)

    getTenants.mockResolvedValueOnce({ data: null, error: 'down' })
    refuse(401, 'no')
    expect(
      (await lookupLoginDirectories(payload)).classicRefusal,
    ).toBeUndefined()
  })
})

describe('Classic accounts with a verification code', () => {
  const sent = (call = 0) => JSON.parse(request.mock.calls[call][0].data)
  const identity = { iv: 'i', key: 'k', token: 't' }

  it.each([1, 2, 3])(
    'lists the account with its reply (mfa %i)',
    async (mfa) => {
      getTenants.mockResolvedValueOnce({
        data: { tenants: [{ name: 'A', tenantId: 'a' }] },
        error: '',
      })
      request.mockResolvedValueOnce({ data: { mfa }, status: 200 })
      const { accounts } = await lookupLoginDirectories(payload)
      expect(accounts.map((a) => a.product)).toEqual(['v6', 'v5'])
      expect(accounts[1].mfaReply).toEqual({ mfa })
    },
  )

  it('reads where the code was sent', async () => {
    const read = async (data: unknown) =>
      (await toClassicMfaChallenge(data, 'bob', 7)).challenge
    expect(await read({ mfa: 1, value: 'bob@example.com' })).toMatchObject({
      destination: 'bob@example.com',
      method: 'email',
    })
    expect(await read({ mfa: 2, value: '0000000042' })).toMatchObject({
      destination: '0000000042',
      method: 'sms',
    })
    expect(
      await read({ mfa: 3, mfaqruri: 'otpauth://x', value: 'bob@example.com' }),
    ).toMatchObject({ method: 'authenticator', setupQrCodeUri: '' })
    expect(request).not.toHaveBeenCalled()
  })

  it('sets up the authenticator app on first use', async () => {
    request.mockResolvedValueOnce({ data: { qrCodeUri: 'otpauth://new' } })
    const result = await toClassicMfaChallenge(
      { mfa: 3, tenantId: 9, value: 'bob@example.com' },
      'bob',
    )
    expect(result.challenge).toMatchObject({
      method: 'setup',
      setupQrCodeUri: 'otpauth://new',
    })
    expect(request.mock.calls[0][0]).toMatchObject({
      headers: { Token: 'tenantId 9' },
      url: '/authenticate/setupAuthenticator',
    })

    request.mockRejectedValueOnce(new Error('down'))
    const failed = await toClassicMfaChallenge({ mfa: 3 }, 'bob')
    expect(failed.challenge).toBeNull()
    expect(failed.error).not.toBe('')
  })

  it('checks an email code against the address, a text code against the number', async () => {
    const ok = { data: btoa(JSON.stringify(identity)), status: 200 }
    request.mockResolvedValue(ok)
    const base = { code: '123456', email: 'bob', password: 'x' }
    const result = await verifyClassicMfa(
      {
        ...base,
        challenge: {
          destination: 'bob@example.com',
          method: 'email',
          setupQrCodeUri: '',
        },
      },
      7,
    )
    expect(result).toEqual({ data: identity, error: '' })
    expect(sent()).toMatchObject({
      email: 'bob@example.com',
      mobile: '',
      otp: '123456',
    })
    expect(request.mock.calls[0][0].headers.Token).toBe('tenantId 7')

    await verifyClassicMfa({
      ...base,
      challenge: {
        destination: '0000000042',
        method: 'sms',
        setupQrCodeUri: '',
      },
    })
    expect(sent(1)).toMatchObject({ email: 'bob', mobile: '0000000042' })
    expect(request.mock.calls[1][0].headers.Token).toBe('email bob')
  })

  it('keeps the reason a code is refused', async () => {
    refuse(401, 'Invalid OTP')
    const result = await verifyClassicMfa({
      challenge: { destination: '', method: 'email', setupQrCodeUri: '' },
      code: '000000',
      email: 'bob',
      password: 'x',
    })
    expect(result).toEqual({ data: null, error: 'Invalid OTP' })
  })
})
