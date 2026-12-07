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
  toast: vi.fn(),
}))

vi.mock('@/api/axios', () => ({ axiosV6: {} }))
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => null,
}))
vi.mock('@/components/base/toast/showToast', () => ({ default: mocks.toast }))
vi.mock('../SettingsPageHeader', () => ({ default: () => null }))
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

const renderPage = (isTenantAdmin: boolean) =>
  renderWithProviders(
    <McpSettings isTenantAdmin={isTenantAdmin} onBack={() => undefined} />,
  )

beforeEach(() => {
  mocks.api.getSettings.mockResolvedValue(normalizeMcpSettings(fx.settingsOff))
  mocks.api.listOrgKeys.mockResolvedValue(normalizeMcpOrgKeys(fx.orgKeys))
  mocks.api.activity.mockResolvedValue(normalizeMcpActivity(fx.activity))
  mocks.api.listMyKeys.mockResolvedValue(normalizeMyMcpKeys(fx.playgroundKeys))
  mocks.api.revokeOrgKey.mockResolvedValue(undefined)
  mocks.api.revokeMyKey.mockResolvedValue(undefined)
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
  it("shows the connect steps with this site's address when sign-in is on", async () => {
    const url = 'https://mcp-test.example.com/mcp'
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ protected_resources: [url] }),
      }),
    )
    renderPage(false)
    expect((await screen.findByTestId('mcp-connect-url')).textContent).toBe(url)
    await waitFor(() =>
      expect(screen.getByTestId('mcp-snippet').textContent).toContain(url),
    )
    // Keys are folded away, not removed.
    const advanced = screen.getByTestId('mcp-keys-advanced')
    expect((advanced as HTMLDetailsElement).open).toBe(false)
    expect(advanced.contains(screen.getByTestId('mcp-snippet'))).toBe(true)
  })

  it('hides the connect steps when sign-in is off', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false })
    vi.stubGlobal('fetch', fetchMock)
    renderPage(false)
    expect(await screen.findByTestId('mcp-my-keys')).toBeTruthy()
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(screen.queryByTestId('mcp-connect-steps')).toBeNull()
    expect(screen.queryByTestId('mcp-keys-advanced')).toBeNull()
  })

  it('shows only "My MCP keys" to people who are not Tenant Admins', async () => {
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

  it('shows a new key once and never logs it', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    mocks.api.createMyKey.mockResolvedValue({ apiKey: fx.createdKey.apiKey })
    const queryClient = new QueryClient()
    renderWithProviders(
      <QueryClientProvider client={queryClient}>
        <McpSettings isTenantAdmin={false} onBack={() => undefined} />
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
})
