// @vitest-environment jsdom
//
// Staff console > Tenants and models > Agent Builder setup, with the API mocked: install lists installed/skipped/issues.
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentBuilderSetupCard from './AgentBuilderSetupCard'

const api = vi.hoisted(() => ({
  installAgentBuilderStarters: vi.fn(),
}))
vi.mock('@/api/v6/staff', () => api)
vi.mock('@/components/base/toast/showToast', () => ({ default: vi.fn() }))
// The real Icon loads icon data on a timer that can fire after jsdom is torn down; these tests do not look at icons.
vi.mock('@iconify/react', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@iconify/react')>()),
  Icon: () => <span />,
}))
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))

beforeEach(() => {
  api.installAgentBuilderStarters.mockResolvedValue({
    installed: [
      { slug: 'document-preparation', state: 'published', version: 1 },
      {
        issues: ['unknown rule id QUAL-1'],
        slug: 'ftl-qualify',
        state: 'draft',
        version: 1,
      },
    ],
    skipped: [{ reason: 'up_to_date', slug: 'other', version: 3 }],
  })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('AgentBuilderSetupCard', () => {
  it('installs for the chosen customer and lists installed, skipped and issues', async () => {
    renderWithProviders(<AgentBuilderSetupCard tenantId='tenant-1' />)
    fireEvent.click(
      screen.getByRole('button', { name: 'Install starter agents' }),
    )
    await waitFor(() =>
      expect(api.installAgentBuilderStarters).toHaveBeenCalledWith('tenant-1'),
    )
    const list = await screen.findByLabelText('Install result')
    expect(list.textContent).toContain(
      'Installed document-preparation v1 (published)',
    )
    expect(list.textContent).toContain('Installed ftl-qualify v1 (draft)')
    expect(list.textContent).toContain('Issue: unknown rule id QUAL-1')
    expect(list.textContent).toContain('Skipped other v3')
  })
})
