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

  const paired = {
    ...details,
    default_tenant_id: 'sb',
    environment: 'live',
    environments: [
      {
        blocked: null,
        environment: 'live',
        organization: 'Example Org',
        scopes: ['mcp-read'],
        tenant_id: 'app',
        toolsets: ['account'],
      },
      {
        blocked: null,
        environment: 'sandbox',
        organization: 'Example Org - SB',
        scopes: ['mcp-read', 'mcp'],
        tenant_id: 'sb',
        toolsets: ['account', 'documents'],
      },
    ],
  }

  const approveWith = async () => {
    fireEvent.click(screen.getByRole('checkbox'))
    fireEvent.click(screen.getByTestId('oauth-approve'))
  }

  it('offers the App or the Sandbox, starting with the Sandbox', async () => {
    post.mockImplementation((url: string) =>
      Promise.resolve({
        data: url.endsWith('details')
          ? paired
          : { redirect_url: 'http://127.0.0.1:5173/cb?code=x' },
      }),
    )
    const redirect = show()
    await screen.findByTestId('oauth-approve')

    const text = screen.getByTestId('oauth-consent').textContent
    expect(text).toContain('Example Org - SB (Sandbox)')
    expect(text).toContain('account, documents')
    expect(screen.queryByTestId('oauth-live-warning')).toBeNull()

    fireEvent.click(screen.getByText('Read and write'))
    await approveWith()
    await waitFor(() => expect(redirect).toHaveBeenCalled())
    expect(post.mock.calls[1]![1]).toMatchObject({
      granted_scope: 'mcp',
      tenant_id: 'sb',
    })
  })

  it('warns when the App (Live) is chosen and connects that one', async () => {
    post.mockImplementation((url: string) =>
      Promise.resolve({
        data: url.endsWith('details')
          ? paired
          : { redirect_url: 'http://127.0.0.1:5173/cb?code=x' },
      }),
    )
    const redirect = show()
    await screen.findByTestId('oauth-approve')

    fireEvent.click(screen.getByText('App (Live)'))
    expect(screen.getByTestId('oauth-consent').textContent).toContain(
      'Example Org (Live)',
    )
    expect(screen.getByTestId('oauth-live-warning')).toBeTruthy()
    // The App allows read only here.
    expect(screen.queryByText('Read and write')).toBeNull()

    await approveWith()
    await waitFor(() => expect(redirect).toHaveBeenCalled())
    expect(post.mock.calls[1]![1]).toMatchObject({
      granted_scope: 'mcp-read',
      tenant_id: 'app',
    })
  })

  it('shows no choice and sends no organization without a pair', async () => {
    post.mockImplementation((url: string) =>
      Promise.resolve({
        data: url.endsWith('details')
          ? details
          : { redirect_url: 'http://127.0.0.1:5173/cb?code=x' },
      }),
    )
    const redirect = show()
    await screen.findByTestId('oauth-approve')
    expect(screen.queryByText('App (Live)')).toBeNull()

    await approveWith()
    await waitFor(() => expect(redirect).toHaveBeenCalled())
    expect(post.mock.calls[1]![1].tenant_id).toBeUndefined()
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
