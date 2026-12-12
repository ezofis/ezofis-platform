// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import DeletedTables from './DeletedTables'

const mocks = vi.hoisted(() => ({ list: vi.fn(), restore: vi.fn() }))
vi.mock('@/api/v6/dataTables', async (original) => ({
  ...(await original<object>()),
  listDeletedDataTables: mocks.list,
  restoreDataTable: mocks.restore,
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it('lists deleted tables and brings one back', async () => {
  mocks.list.mockResolvedValue([
    {
      deletedAtUtc: '2026-12-11T18:42:26Z',
      deletedByName: 'Ana Lopez',
      description: null,
      id: 't1',
      name: 'Prices',
      rowCount: 3,
    },
  ])
  mocks.restore.mockResolvedValue({ id: 't1' })
  renderWithProviders(<DeletedTables opened={true} onClose={() => {}} />)

  expect(await screen.findByText('Prices')).toBeTruthy()
  expect(screen.getByText(/Ana Lopez/)).toBeTruthy()
  fireEvent.click(screen.getByText('Bring back'))
  await waitFor(() => expect(mocks.restore.mock.calls[0]?.[0]).toBe('t1'))
})

it('says so when nothing was deleted', async () => {
  mocks.list.mockResolvedValue([])
  renderWithProviders(<DeletedTables opened={true} onClose={() => {}} />)
  expect(await screen.findByText('No deleted tables.')).toBeTruthy()
})
