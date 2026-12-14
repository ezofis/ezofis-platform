// @vitest-environment jsdom
import { cleanup, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import TableHistory from './TableHistory'

const mocks = vi.hoisted(() => ({ changes: vi.fn() }))
vi.mock('@/api/v6/dataTables', async (original) => ({
  ...(await original<object>()),
  listDataTableChanges: mocks.changes,
}))

// Icons load over the network after the test ends; they are not what is under test.
vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const column = (key: string, label: string) => ({
  key,
  label,
  required: false,
  type: 'TEXT' as const,
})
const change = (over: object) => ({
  action: 'update',
  agent: null,
  atUtc: '2026-12-11T18:42:26Z',
  changedBy: 'Ana via MCP (Claude, key …6515)',
  id: 'c1',
  newValues: { amount: '7' },
  note: null,
  oldValues: { amount: '5' },
  rowCount: null,
  rowId: 'r1',
  runId: null,
  via: 'via MCP (Claude, key …6515)',
  ...over,
})

it('shows who changed what, and how', async () => {
  mocks.changes.mockResolvedValue({
    items: [
      change({}),
      change({
        action: 'update',
        agent: 'price-updater',
        changedBy: 'Agent price-updater',
        id: 'c2',
        via: null,
      }),
      change({
        action: 'import',
        changedBy: 'Ana',
        id: 'c3',
        newValues: null,
        note: 'Added rows',
        oldValues: null,
        rowCount: 3,
      }),
    ],
    page: 1,
    pageSize: 25,
    total: 3,
  })
  renderWithProviders(
    <TableHistory
      columns={[column('amount', 'Amount')]}
      tableId='t1'
      opened
      onClose={vi.fn()}
    />,
  )
  expect(
    await screen.findByText('Ana via MCP (Claude, key …6515)'),
  ).toBeTruthy()
  expect(screen.getByText('Agent price-updater')).toBeTruthy()
  expect(screen.getAllByText(/5 → 7/).length).toBe(2)
  expect(screen.getByText('3 rows')).toBeTruthy()
  expect(mocks.changes).toHaveBeenCalledWith('t1', { page: 1, pageSize: 25 })
})

it('says so when nothing was logged', async () => {
  mocks.changes.mockResolvedValue({
    items: [],
    page: 1,
    pageSize: 25,
    total: 0,
  })
  renderWithProviders(
    <TableHistory columns={[]} tableId='t1' opened onClose={vi.fn()} />,
  )
  expect(await screen.findByText(/No changes yet/)).toBeTruthy()
})
