import { afterEach, describe, expect, it, vi } from 'vitest'

const http = vi.hoisted(() => vi.fn())
vi.mock('../axios', () => ({ axiosV6: http }))

import { login } from './auth'

afterEach(() => vi.clearAllMocks())

const sentBody = () => JSON.parse(http.mock.calls[0][0].data)

const refused = () =>
  Object.assign(new Error('request failed'), {
    response: {
      data: {
        error:
          'This account can only open what was shared with it. Use the link you were sent.',
      },
      status: 401,
    },
  })

describe('login for guests', () => {
  it('sends the share token of the link the guest came from', async () => {
    http.mockRejectedValueOnce(refused())
    await login({
      email: 'guest@example.com',
      password: 'secret',
      shareToken: 'share-1',
      tenantId: 't-1',
    })

    expect(sentBody()).toMatchObject({
      email: 'guest@example.com',
      shareToken: 'share-1',
    })
    expect(http.mock.calls[0][0].headers).toEqual({ 'X-Tenant-Id': 't-1' })
  })

  it('sends the sign-request invite token', async () => {
    http.mockRejectedValueOnce(refused())
    await login({
      email: 'guest@example.com',
      password: 'secret',
      signInviteToken: 'invite-1',
      tenantId: 't-1',
    })

    expect(sentBody()).toMatchObject({ signInviteToken: 'invite-1' })
  })

  it('sends no token for a normal sign-in', async () => {
    http.mockRejectedValueOnce(refused())
    await login({ email: 'a@example.com', password: 'secret', tenantId: 't-1' })

    const body = sentBody()
    expect(body.shareToken).toBeUndefined()
    expect(body.signInviteToken).toBeUndefined()
  })

  it('shows the API reason when a guest signs in without a link', async () => {
    http.mockRejectedValueOnce(refused())
    const result = await login({
      email: 'guest@example.com',
      password: 'secret',
      tenantId: 't-1',
    })

    expect(result.error).toBe(
      'This account can only open what was shared with it. Use the link you were sent.',
    )
  })
})
