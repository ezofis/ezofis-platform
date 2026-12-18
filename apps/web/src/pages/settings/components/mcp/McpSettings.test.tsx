import type { ReactNode } from 'react'
// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import * as fx from './__fixtures__/mcpFixtures'

const mocks = vi.hoisted(() => ({
  api: {
    activity: vi.fn(),
    createMyKey: vi.fn(),
    listMyKeys: vi.fn(),
    listOrgKeys: vi.fn(),
    revokeAllOrgKeys: vi.fn(),
    revokeMyKey: vi.fn(),
    revokeOrgKey: vi.fn(),
    updateSettings: vi.fn(),
    getSettings: vi.fn(),
  },
  oauth: { disconnect: vi.fn(), listConnections: vi.fn() },
  toast: vi.fn(),
}))

vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => null,
}))
vi.mock('@/components/base/toast/showToast', () => ({ default: mocks.toast }))
// The header carries the title, the back button and the admin/developer switch.
vi.mock('../SettingsPageHeader', () => ({
  default: ({
    actions,
    leading,
  }: {
    actions?: ReactNode
    leading?: ReactNode
  }) => (
    <div>
      {leading}
      {actions}
    </div>
  ),
}))
vi.mock('@/api/v6/oauth', async (orig) => {
  const real = await orig<typeof import('@/api/v6/oauth')>()
  return { ...real, oauthApi: mocks.oauth }
})
vi.mock('@/api/v6/mcp', async (orig) => {
  const real = await orig<typeof import('@/api/v6/mcp')>()
  return { ...real, mcpApi: mocks.api }
})

import {
  McpError,
  normalizeMcpActivity,
  normalizeMcpOrgKeys,
  normalizeMcpSettings,
  normalizeMyMcpKeys,
} from '@/api/v6/mcp'
import { canSave, fromSettings, setupSnippet, toUpdate } from './mcpModel'
import McpSettings from './McpSettings'

const renderPage = (isAdmin: boolean, onOpenAudit?: () => void) =>
  renderWithProviders(
    <McpSettings
      isAdmin={isAdmin}
      onBack={() => undefined}
      onOpenAudit={onOpenAudit}
    />,
  )

const panelHidden = (id: string) =>
  (document.getElementById(`mcp-panel-${id}`) as HTMLElement).hidden

beforeEach(() => {
  mocks.api.getSettings.mockResolvedValue(normalizeMcpSettings(fx.settingsOff))
  mocks.api.listOrgKeys.mockResolvedValue(normalizeMcpOrgKeys(fx.orgKeys))
  mocks.api.activity.mockResolvedValue(normalizeMcpActivity(fx.activity))
  mocks.api.listMyKeys.mockResolvedValue(normalizeMyMcpKeys(fx.playgroundKeys))
  mocks.api.revokeOrgKey.mockResolvedValue(undefined)
  mocks.api.revokeMyKey.mockResolvedValue(undefined)
  mocks.oauth.listConnections.mockResolvedValue([])
  mocks.oauth.disconnect.mockResolvedValue(undefined)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('mcpModel', () => {
  const off = normalizeMcpSettings(fx.settingsOff)

  it('needs the notice ticked to switch MCP on', () => {
    const form = { ...fromSettings(off), enabled: true }
    expect(canSave(off, form)).toBe(false)
    expect(canSave(off, { ...form, acknowledged: true })).toBe(true)
    expect(toUpdate(off, { ...form, acknowledged: true })).toMatchObject({
      acknowledge_notice: true,
      enabled: true,
    })
  })

  it('does not ask again when MCP is already on', () => {
    const on = normalizeMcpSettings(fx.settingsOn)
    const form = { ...fromSettings(on), readOnlyKeys: false }
    expect(canSave(on, form)).toBe(true)
    expect(toUpdate(on, form)).toEqual({
      acknowledge_notice: false,
      enabled: true,
      read_only_keys: false,
      roles: ['r-dev'],
      toolsets_allowed: ['account', 'agents', 'documents'],
    })
  })

  it('reads the key from the environment in every snippet', () => {
    for (const client of ['claude', 'codex', 'copilot'] as const) {
      expect(setupSnippet(client)).toMatch(/EZOFIS_MCP_KEY/)
      expect(setupSnippet(client)).not.toMatch(/ezm_/)
    }
  })
})

describe('McpSettings', () => {
  it('leads with signing in, with no key, when sign-in is on, and keeps the key as the second way', async () => {
    const url = 'https://mcp-test.example.com/mcp'
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ protected_resources: [url] }),
      }),
    )
    renderPage(false)
    expect(await screen.findByTestId('mcp-connect-flow')).toBeTruthy()
    const signIn = await screen.findByTestId('mcp-signin-snippet')
    expect(signIn.textContent).toBe(
      `claude mcp add --transport http ezofis ${url}`,
    )
    expect(signIn.textContent).not.toMatch(/Authorization|EZOFIS_MCP_KEY/)
    expect(screen.queryByTestId('mcp-snippet')).toBeNull()

    // The key way is one click away and still uses this site's address.
    fireEvent.click(screen.getByText('Use a key instead'))
    await waitFor(() =>
      expect(screen.getByTestId('mcp-snippet').textContent).toContain(url),
    )
    expect(screen.getByTestId('mcp-snippet').textContent).toContain(
      'EZOFIS_MCP_KEY',
    )
    expect(screen.queryByTestId('mcp-signin-snippet')).toBeNull()
  })

  it('keeps Codex on a key where sign-in is on, as it has no browser sign-in here', async () => {
    const url = 'https://mcp-test.example.com/mcp'
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ protected_resources: [url] }),
      }),
    )
    renderPage(false)
    expect(await screen.findByTestId('mcp-signin-snippet')).toBeTruthy()
    fireEvent.click(screen.getByText('Codex'))
    await waitFor(() =>
      expect(screen.getByTestId('mcp-snippet').textContent).toContain(
        'config.toml',
      ),
    )
    expect(screen.queryByTestId('mcp-signin-snippet')).toBeNull()
  })

  it('shows the three assistants and sets up the one picked', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))
    renderPage(false)
    expect(await screen.findByTestId('mcp-my-keys')).toBeTruthy()
    expect(screen.getAllByRole('radio')).toHaveLength(3)
    expect(screen.getByTestId('mcp-snippet').textContent).toContain(
      'claude mcp add',
    )
    fireEvent.click(screen.getByText('Codex'))
    await waitFor(() =>
      expect(screen.getByTestId('mcp-snippet').textContent).toContain(
        'config.toml',
      ),
    )
  })

  it('shows only "My MCP keys" to people who are not Admins', async () => {
    renderPage(false)
    expect(await screen.findByTestId('mcp-my-keys')).toBeTruthy()
    expect(screen.queryByTestId('mcp-admin')).toBeNull()
    expect(mocks.api.getSettings).not.toHaveBeenCalled()
    expect(mocks.api.listOrgKeys).not.toHaveBeenCalled()
    expect(mocks.api.activity).not.toHaveBeenCalled()
    // Only MCP keys, never the public-API key.
    expect(screen.getByText('Laptop')).toBeTruthy()
    expect(screen.queryByText('Invoice import script')).toBeNull()
    expect(screen.getByTestId('mcp-snippet').textContent).toContain(
      'EZOFIS_MCP_KEY',
    )
  })

  it('switches MCP on only after the notice is accepted, with the chosen roles', async () => {
    mocks.api.updateSettings.mockResolvedValue(
      normalizeMcpSettings(fx.settingsOn),
    )
    renderPage(true)
    expect(await screen.findByTestId('mcp-notice')).toBeTruthy()
    const save = () =>
      screen.getByTestId('mcp-settings-save') as HTMLButtonElement

    fireEvent.click(screen.getByText('Allow MCP for this organization'))
    expect(save().disabled).toBe(true)
    fireEvent.click(screen.getByText('Developers'))
    fireEvent.click(
      screen.getByText(
        'I have read this notice and my organization allows these tools.',
      ),
    )
    await waitFor(() => expect(save().disabled).toBe(false))
    fireEvent.click(save())
    await waitFor(() =>
      expect(mocks.api.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          acknowledge_notice: true,
          enabled: true,
          roles: ['r-dev'],
        }),
      ),
    )
  })

  it('lists every key in the organization and revokes one after asking', async () => {
    renderPage(true)
    expect(await screen.findByTestId('mcp-org-keys')).toBeTruthy()
    expect(screen.getByTestId('mcp-org-keys').textContent).toContain(
      'sam.kim@example.com',
    )
    fireEvent.click(screen.getByTestId('mcp-org-revoke-k2'))
    expect(mocks.api.revokeOrgKey).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('mcp-org-revoke-k2-confirm'))
    await waitFor(() =>
      expect(mocks.api.revokeOrgKey).toHaveBeenCalledWith('k2'),
    )
    expect(await screen.findByTestId('mcp-activity')).toBeTruthy()
    expect(screen.getByText('doc_delete_permanently')).toBeTruthy()
  })

  it('offers Revoke all only when there are two or more keys and apps', async () => {
    const all = normalizeMcpOrgKeys(fx.orgKeys)
    expect(all.length).toBeGreaterThan(1)
    renderPage(true)
    expect(await screen.findByTestId('mcp-org-revoke-k2')).toBeTruthy()
    expect(screen.getByTestId('mcp-revoke-all')).toBeTruthy()
    cleanup()

    mocks.api.listOrgKeys.mockResolvedValue(all.slice(0, 1))
    renderPage(true)
    expect(
      await screen.findByTestId(`mcp-org-revoke-${all[0].id}`),
    ).toBeTruthy()
    expect(screen.queryByTestId('mcp-revoke-all')).toBeNull()
  })

  it('shows a new key once and never logs it', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    mocks.api.createMyKey.mockResolvedValue({ apiKey: fx.createdKey.apiKey })
    const queryClient = new QueryClient()
    renderWithProviders(
      <QueryClientProvider client={queryClient}>
        <McpSettings isAdmin={false} onBack={() => undefined} />
      </QueryClientProvider>,
    )
    fireEvent.click(await screen.findByTestId('mcp-create-show'))
    fireEvent.change(screen.getByPlaceholderText(/Claude Code on my laptop/), {
      target: { value: 'My laptop' },
    })
    fireEvent.click(screen.getByTestId('mcp-create-submit'))

    expect((await screen.findByTestId('mcp-new-key-value')).textContent).toBe(
      fx.createdKey.apiKey,
    )
    expect(mocks.api.createMyKey).toHaveBeenCalledWith({
      daysValid: 30,
      name: 'My laptop',
      scope: 'mcp-read',
    })
    // Not kept in the query cache or the mutation cache.
    expect(
      JSON.stringify(
        queryClient
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
      ),
    ).not.toContain(fx.createdKey.apiKey)
    expect(
      JSON.stringify(
        queryClient
          .getMutationCache()
          .getAll()
          .map((m) => m.state.data),
      ),
    ).not.toContain(fx.createdKey.apiKey)

    fireEvent.click(screen.getByTestId('mcp-new-key-done'))
    expect(screen.queryByTestId('mcp-new-key')).toBeNull()
    expect(document.body.textContent).not.toContain(fx.createdKey.apiKey)
    expect(JSON.stringify(log.mock.calls)).not.toContain(fx.createdKey.apiKey)
    log.mockRestore()
  })

  it('asks for a name and explains a refusal from the server', async () => {
    mocks.api.createMyKey.mockRejectedValue(new McpError('mcp_disabled', 403))
    renderPage(false)
    fireEvent.click(await screen.findByTestId('mcp-create-show'))
    fireEvent.click(screen.getByTestId('mcp-create-submit'))
    expect(await screen.findByText(/Give the key a name/)).toBeTruthy()
    expect(mocks.api.createMyKey).not.toHaveBeenCalled()

    fireEvent.change(screen.getByPlaceholderText(/Claude Code on my laptop/), {
      target: { value: 'x' },
    })
    fireEvent.click(screen.getByTestId('mcp-create-submit'))
    expect(
      (await screen.findByTestId('mcp-create-error')).textContent,
    ).toContain('MCP is switched off for your organization')
  })

  it('revokes an own key after asking', async () => {
    renderPage(false)
    fireEvent.click(await screen.findByTestId('mcp-my-revoke-k1'))
    fireEvent.click(screen.getByTestId('mcp-my-revoke-k1-confirm'))
    await waitFor(() =>
      expect(mocks.api.revokeMyKey).toHaveBeenCalledWith('k1'),
    )
  })

  it('shows Set up first to an Admin and switches to the developer view', async () => {
    renderPage(true)
    expect(await screen.findByTestId('mcp-notice')).toBeTruthy()
    const tabs = () => screen.getAllByRole('tab').map((x) => x.textContent)
    expect(tabs()).toEqual(
      expect.arrayContaining(['Set up', 'Connected apps', 'Activity']),
    )
    expect(tabs()).not.toContain('Connect')
    expect(panelHidden('setup')).toBe(false)
    expect(panelHidden('connect')).toBe(true)

    fireEvent.click(screen.getByText("I'm a developer"))
    await waitFor(() => expect(tabs()).toContain('Connect'))
    expect(tabs()).not.toContain('Set up')
    expect(panelHidden('connect')).toBe(false)
    expect(panelHidden('setup')).toBe(true)
  })

  it('gives a person who is not an Admin only the developer view', async () => {
    renderPage(false)
    expect(await screen.findByTestId('mcp-my-keys')).toBeTruthy()
    expect(screen.queryByText("I'm an admin")).toBeNull()
    const names = screen.getAllByRole('tab').map((x) => x.textContent)
    expect(names).toContain('Connect')
    expect(names).not.toContain('Set up')
    expect(names).not.toContain('Activity')
  })

  it('keeps roles and toolsets locked until MCP is switched on', async () => {
    renderPage(true)
    await screen.findByTestId('mcp-notice')
    const developers = () =>
      screen.getByRole('checkbox', { name: 'Developers' }) as HTMLInputElement
    const documents = () =>
      screen.getByRole('checkbox', { name: 'Documents' }) as HTMLInputElement
    expect(developers().disabled).toBe(true)
    expect(documents().disabled).toBe(true)
    // Unticked while MCP is off; the saved choices come back once it is on.
    expect(documents().checked).toBe(false)

    fireEvent.click(screen.getByText('Allow MCP for this organization'))
    await waitFor(() => expect(developers().disabled).toBe(false))
    expect(documents().disabled).toBe(false)
    expect(documents().checked).toBe(true)

    fireEvent.click(screen.getByText('Clear all'))
    await waitFor(() => expect(documents().checked).toBe(false))
    expect(screen.getByText('Select all')).toBeTruthy()
  })

  it('sets up the assistant that was picked', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))
    renderPage(false)
    await screen.findByTestId('mcp-my-keys')
    expect(screen.getAllByRole('radio')).toHaveLength(3)
    fireEvent.click(screen.getByText('GitHub Copilot'))
    await waitFor(() =>
      expect(screen.getByTestId('mcp-snippet').textContent).toContain(
        '"servers"',
      ),
    )
  })

  it('lists the apps connected by sign-in and disconnects one after asking', async () => {
    mocks.oauth.listConnections.mockResolvedValue([
      {
        createdAt: '2026-12-07T10:00:00Z',
        expiresAt: '2027-01-06T10:00:00Z',
        id: 'c1',
        lastUsedAt: null,
        name: 'opencode',
        scope: 'mcp',
      },
    ])
    renderPage(false)
    expect(await screen.findByTestId('oauth-connected-apps')).toBeTruthy()
    expect(screen.getByTestId('oauth-connected-apps').textContent).toContain(
      'opencode',
    )
    fireEvent.click(screen.getByTestId('oauth-disconnect-c1'))
    expect(mocks.oauth.disconnect).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId('oauth-disconnect-c1-confirm'))
    // TanStack Query also passes its own context as a second argument.
    await waitFor(() => expect(mocks.oauth.disconnect).toHaveBeenCalled())
    expect(mocks.oauth.disconnect.mock.calls[0][0]).toBe('c1')
  })

  it('refreshes the activity and opens Audit & Monitoring from it', async () => {
    const openAudit = vi.fn()
    renderPage(true, openAudit)
    await screen.findByTestId('mcp-activity')
    const before = mocks.api.activity.mock.calls.length
    fireEvent.click(screen.getByText('Refresh'))
    await waitFor(() =>
      expect(mocks.api.activity.mock.calls.length).toBeGreaterThan(before),
    )
    fireEvent.click(screen.getByText('Open Audit & Logs'))
    expect(openAudit).toHaveBeenCalledTimes(1)
  })

  it('shows the notice in orange until it is accepted, then in green', async () => {
    const { unmount } = renderPage(true)
    const notice = await screen.findByTestId('mcp-notice')
    expect(notice.className).toContain('bg-orange-2')
    expect(notice.className).not.toContain('bg-green-2')
    unmount()

    mocks.api.getSettings.mockResolvedValue(normalizeMcpSettings(fx.settingsOn))
    renderPage(true)
    await screen.findByTestId('mcp-notice-accepted')
    expect(screen.getByTestId('mcp-notice').className).toContain('bg-green-2')
    expect(screen.getByTestId('mcp-notice').className).not.toContain(
      'bg-orange-2',
    )
  })
})
