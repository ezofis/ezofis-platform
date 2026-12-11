// @vitest-environment jsdom
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentTablesEditor, { type AgentDynamicTables } from './AgentTablesEditor'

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
vi.mock('@/api/v6/dataTables', async (original) => ({
  ...(await original<object>()),
  listDataTableRows: vi.fn().mockResolvedValue({
    items: [
      {
        id: 'r1',
        modifiedAtUtc: '2026-12-11T05:00:00Z',
        modifiedByName: 'Pat',
        values: { code: 'ZZ-100' },
      },
    ],
    total: 1,
  }),
  getDataTable: vi.fn().mockResolvedValue({
    access: [],
    columns: [{ key: 'code', label: 'Code', required: false, type: 'TEXT' }],
    id: 't1',
    name: 'Prices',
    permissions: {
      canAdd: true,
      canDelete: true,
      canEdit: true,
      canManage: true,
      canView: true,
    },
    source: { syncIntervalMinutes: 0, type: 'MANUAL' },
  }),
}))
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<object>()),
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
}))

const prices = {
  columns: ['Code'],
  description: 'Prices',
  missing: false,
  name: 'prices',
  tableId: 't1',
  title: 'Prices',
}

const editor = (tables: AgentDynamicTables['tables']) => (
  <AgentTablesEditor
    dynamic={{ link: vi.fn(), tables, unlink: vi.fn() }}
    slug='toy'
    status='ready'
  />
)

const open = async () => {
  fireEvent.click(screen.getByText('Tables'))
  fireEvent.click(await screen.findByTestId('agent-dynamic-table-prices'))
}

describe('a Dynamic table of the agent', () => {
  afterEach(cleanup)

  it('shows its rows to fill in, with no empty Lookup row beside it', async () => {
    renderWithProviders(editor([prices]))
    await open()
    expect(await screen.findByDisplayValue('ZZ-100')).toBeTruthy()
    expect(screen.getByText('Code')).toBeTruthy()
    expect(screen.queryByText('Lookup')).toBeNull()
    expect(screen.queryByLabelText('Remove column')).toBeNull()
  })

  it('leaves nothing behind once it is removed', async () => {
    const view = renderWithProviders(editor([prices]))
    await open()
    fireEvent.click(screen.getByText('Remove from agent'))
    view.rerender(editor([]))
    expect(screen.queryByText('Lookup')).toBeNull()
    expect(screen.queryByTestId('agent-table-prices')).toBeNull()
  })
})
