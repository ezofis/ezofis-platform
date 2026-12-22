// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentDataApi } from '@/api/v6/agentData'
import { getDataTable, setAgentWriter } from '@/api/v6/dataTables'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import AgentTablesEditor, { type AgentDynamicTables } from './AgentTablesEditor'

// Icons load on a timer that can outlive the test environment.
vi.mock('@iconify/react', async (original) => ({
  ...(await original<object>()),
  Icon: () => null,
}))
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
  listAgentWriters: vi.fn().mockResolvedValue([]),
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
  listDataTables: vi.fn().mockResolvedValue([
    {
      columnCount: 1,
      id: 't1',
      lastSyncedAtUtc: null,
      name: 'Prices',
      rowCount: 3,
      sourceType: 'MANUAL',
    },
  ]),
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
  setAgentWriter: vi.fn().mockResolvedValue(undefined),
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

const setWriteKey = vi.fn().mockResolvedValue(undefined)

const editor = (tables: AgentDynamicTables['tables']) => (
  <AgentTablesEditor
    dynamic={{ link: vi.fn(), tables, unlink: vi.fn(), setWriteKey }}
    slug='toy'
    status='ready'
  />
)

const open = async () => {
  fireEvent.click(screen.getByText('Tables'))
  fireEvent.click(await screen.findByTestId('agent-dynamic-table-prices'))
}

const model = (type: string, canManage = true) => ({
  access: [],
  columns: [{ key: 'code', label: 'Code', required: false, type: 'TEXT' }],
  id: 't1',
  name: 'Prices',
  permissions: {
    canAdd: true,
    canDelete: true,
    canEdit: true,
    canManage,
    canView: true,
  },
  source: { syncIntervalMinutes: 0, type },
})

describe('a Dynamic table of the agent', () => {
  afterEach(() => {
    cleanup()
    vi.mocked(getDataTable).mockResolvedValue(model('MANUAL') as never)
  })

  it('says what the linked table holds on its row in the list', async () => {
    renderWithProviders(editor([prices]))
    fireEvent.click(screen.getByText('Tables'))
    expect(await screen.findByText('3 rows')).toBeTruthy()
    expect(screen.getByText('Manual')).toBeTruthy()
  })

  it('says why the agent cannot write to a synced table', async () => {
    vi.mocked(getDataTable).mockResolvedValue(model('QUICKBOOKS') as never)
    renderWithProviders(editor([prices]))
    await open()
    const why = await screen.findByTestId('agent-write-reason')
    expect(why.textContent).toContain('Agents can only read this table')
    expect(why.textContent).toContain('QuickBooks')
    expect(
      screen.queryByLabelText('Let this agent add and update rows'),
    ).toBeNull()
  })

  it('says who can let the agent write when the person does not manage the table', async () => {
    vi.mocked(getDataTable).mockResolvedValue(model('MANUAL', false) as never)
    renderWithProviders(editor([prices]))
    await open()
    const why = await screen.findByTestId('agent-write-reason')
    expect(why.textContent).toContain('Only someone who manages this table')
  })

  it('explains the switch while writing is off', async () => {
    renderWithProviders(editor([prices]))
    await open()
    const why = await screen.findByTestId('agent-write-reason')
    expect(why.textContent).toContain('the agent only reads this table')
  })

  it('shows its rows to fill in, with no empty Lookup row beside it', async () => {
    renderWithProviders(editor([prices]))
    await open()
    expect(await screen.findByDisplayValue('ZZ-100')).toBeTruthy()
    expect(screen.getByText('Code')).toBeTruthy()
    expect(screen.queryByText('Lookup')).toBeNull()
    expect(screen.queryByLabelText('Remove column')).toBeNull()
  })

  it('lets a manager allow the agent to write, keyed by a column', async () => {
    renderWithProviders(editor([prices]))
    await open()
    const box = await screen.findByLabelText(
      'Let this agent add and update rows',
    )
    await waitFor(() => expect(box).toHaveProperty('disabled', false))
    fireEvent.click(box)
    await waitFor(() =>
      expect(setAgentWriter).toHaveBeenCalledWith('t1', 'toy', true),
    )
    expect(setWriteKey).toHaveBeenCalledWith('prices', 'code')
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

describe('masters of a workflow step in the Tables list', () => {
  afterEach(cleanup)

  it('lists the masters first, without the empty message', async () => {
    renderWithProviders(
      <AgentTablesEditor
        masterCount={2}
        slug='toy'
        status='ready'
        masters={(rows) => (
          <table>
            <tbody data-testid='masters-rows'>{rows}</tbody>
          </table>
        )}
      />,
    )
    fireEvent.click(screen.getByText('Tables'))
    expect(await screen.findByTestId('masters-rows')).toBeTruthy()
    await waitFor(() => expect(agentDataApi.overview).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByTestId('table-new')).toBeTruthy())
    expect(screen.queryByText(/This agent has no tables yet/)).toBeNull()
  })

  it("shows the agent's own tables as rows of the masters' grid, closed until clicked", async () => {
    vi.mocked(agentDataApi.overview).mockResolvedValueOnce({
      rulebooks: [],
      save: { evaluation_gate: false },
      tables: [
        {
          declared: true,
          has_draft: false,
          name: 'matters',
          revisions: 1,
          rows: 3,
          template: null,
        },
      ],
    } as unknown as Awaited<ReturnType<typeof agentDataApi.overview>>)
    renderWithProviders(
      <AgentTablesEditor
        masterCount={1}
        slug='toy'
        status='ready'
        masters={(rows) => (
          <table>
            <tbody data-testid='masters-rows'>{rows}</tbody>
          </table>
        )}
      />,
    )
    fireEvent.click(screen.getByText('Tables'))
    const row = await screen.findByTestId('agent-table-matters')
    expect(screen.getByTestId('masters-rows').contains(row)).toBe(true)
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(row.closest('tr')?.textContent).toContain('3 rows')
  })

  it('still says there are no tables when the agent reads no master', async () => {
    renderWithProviders(<AgentTablesEditor slug='toy' status='ready' />)
    fireEvent.click(screen.getByText('Tables'))
    expect(await screen.findByText(/This agent has no tables yet/)).toBeTruthy()
  })
})
