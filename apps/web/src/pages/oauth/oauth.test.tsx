// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'

const post = vi.hoisted(() => vi.fn())
vi.mock('@/api/axios', () => ({ axiosV6: { post } }))

import { authorizeParams } from '@/api/v6/oauth'
import ConsentPage from './ConsentPage'

const details = {
  blocked: null,
  client_name: 'Claude Code',
  email: 'jordan@example.com',
  organization: 'Example Org',
  redirect_host: '127.0.0.1:5173',
  redirect_is_local: true,
  scopes: ['mcp-read', 'mcp'],
  toolsets: ['account'],
}

const show = (redirect = vi.fn()) => {
  renderWithProviders(
    <QueryClientProvider client={new QueryClient()}>
      <ConsentPage query='?client_id=c1&state=s&extra=x' redirect={redirect} />
    </QueryClientProvider>,
  )
  return redirect
}

afterEach(() => {
  cleanup()
  post.mockReset()
})

describe('OAuth consent', () => {
  it.each([
    ['sandbox', 'Example Org (Sandbox)'],
    ['live', 'Example Org (Live)'],
  ])(
    'names the %s environment next to the organization',
    async (environment, shown) => {
      post.mockResolvedValue({ data: { ...details, environment } })
      show()

      await screen.findByTestId('oauth-approve')
      expect(screen.getByTestId('oauth-consent').textContent).toContain(shown)
    },
  )

  it('shows the organization alone when the environment is not known', async () => {
    post.mockResolvedValue({ data: details })
    show()

    await screen.findByTestId('oauth-approve')
    expect(screen.getByTestId('oauth-consent').textContent).toContain(
      'in Example Org,',
    )
  })

  it('sends only the authorization request parameters', () => {
    expect(authorizeParams('?client_id=c1&decision=approve&x=1')).toEqual({
      client_id: 'c1',
    })
  })

  it('needs the notice, and grants read only unless the person chooses more', async () => {
    post.mockImplementation((url: string) =>
      Promise.resolve({
        data: url.endsWith('details')
          ? details
          : { redirect_url: 'http://127.0.0.1:5173/cb?code=x' },
      }),
    )
    const redirect = show()
    const approve = await screen.findByTestId('oauth-approve')
    expect(approve.hasAttribute('disabled')).toBe(true)

    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(approve)

    await waitFor(() => expect(redirect).toHaveBeenCalled())
    expect(post.mock.calls[1]![1]).toMatchObject({
      acknowledge_notice: true,
      client_id: 'c1',
      decision: 'approve',
      granted_scope: 'mcp-read',
    })
  })

  it('shows a refused request without any way to approve', async () => {
    post.mockRejectedValue({
      response: { data: { error_description: 'Not registered.' } },
    })
    const redirect = show()
    expect((await screen.findByRole('alert')).textContent).toBe(
      'Not registered.',
    )
    expect(screen.queryByTestId('oauth-approve')).toBeNull()
    expect(redirect).not.toHaveBeenCalled()
  })
})
