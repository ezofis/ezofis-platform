import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loginClassic } from './classicAuth'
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

describe('classicRefusal', () => {
  it('reports the reason for a Classic-only account', async () => {
    refuse(401, 'You should login with Microsoft')
    expect((await lookupLoginDirectories(payload)).classicRefusal).toEqual({
      message: 'You should login with Microsoft',
      mfa: false,
    })
  })

  it.each([1, 2, 3])(
    'reports a verification code request (mfa %i)',
    async (mfa) => {
      request.mockResolvedValueOnce({ data: { mfa }, status: 200 })
      const result = await lookupLoginDirectories(payload)
      expect(result.accounts).toEqual([])
      expect(result.classicRefusal?.mfa).toBe(true)
    },
  )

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

    getTenants.mockResolvedValueOnce({ data: null, error: 'down' })
    refuse(401, 'no')
    expect(
      (await lookupLoginDirectories(payload)).classicRefusal,
    ).toBeUndefined()
  })
})
