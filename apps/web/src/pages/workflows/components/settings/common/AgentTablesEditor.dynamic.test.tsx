// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentTablesEditor from './AgentTablesEditor'

vi.mock('@/api/v6/agentData', () => ({
  agentDataApi: {
    overview: vi.fn().mockResolvedValue({
      rulebooks: [],
      save: { evaluation_gate: false },
      tables: [],
    }),
  },
  AgentDataIssues: class extends Error {},
}))

describe('a Dynamic table of the agent', () => {
  afterEach(cleanup)

  it('opens on its own, with no empty Lookup row beside it', async () => {
    renderWithProviders(
      <AgentTablesEditor
        slug='toy'
        status='ready'
        dynamic={{
          link: vi.fn(),
          tables: [
            {
              columns: ['Code'],
              description: 'Prices',
              missing: false,
              name: 'prices',
              tableId: 't1',
              title: 'Prices',
            },
          ],
          unlink: vi.fn(),
        }}
      />,
    )
    fireEvent.click(screen.getByText('Tables'))
    fireEvent.click(await screen.findByTestId('agent-dynamic-table-prices'))
    expect(screen.getByText('Remove from agent')).toBeTruthy()
    expect(screen.queryByText('Lookup')).toBeNull()
  })
})
