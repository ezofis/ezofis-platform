// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import TableEntries from './TableEntries'

const mocks = vi.hoisted(() => ({
  add: vi.fn(),
  job: vi.fn(),
  list: vi.fn(),
  table: vi.fn(),
  updateRow: vi.fn(),
  updateTable: vi.fn(),
}))
vi.mock('@/api/v6/dataTables', async (original) => ({
  ...(await original<object>()),
  addDataTableRow: mocks.add,
  listDataTableRows: mocks.list,
  updateDataTable: mocks.updateTable,
  updateDataTableRow: mocks.updateRow,
  getDataTable: mocks.table,
  getDataTableJob: mocks.job,
}))

const column = (key: string, label: string, required = false) => ({
  key,
  label,
  required,
  type: 'TEXT',
})
const model = (permissions = {}) => ({
  access: [],
  columns: [column('code', 'Code', true), column('note', 'Note')],
  description: '',
  id: 't1',
  lastSyncedAtUtc: null,
  lastSyncError: null,
  name: 'Prices',
  permissions: {
    canAdd: true,
    canDelete: true,
    canEdit: true,
    canManage: true,
    canView: true,
    ...permissions,
  },
  rowCount: 1,
  source: { syncIntervalMinutes: 0, type: 'MANUAL' },
})
const row = (id: string, values: object) => ({
  id,
  modifiedAtUtc: '2026-12-11T05:00:00Z',
  modifiedByName: 'Pat',
  values,
})

beforeEach(() => {
  // Cells only save when the window has the cursor.
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  mocks.job.mockResolvedValue(null)
  mocks.table.mockResolvedValue(model())
  mocks.list.mockResolvedValue({
    items: [row('r1', { code: 'A', note: null })],
    page: 1,
    pageSize: 25,
    total: 1,
  })
  mocks.add.mockImplementation(async (_, values) => row('r2', values))
  mocks.updateRow.mockImplementation(async (_, id, values) => row(id, values))
  mocks.updateTable.mockImplementation(async (_, body) => ({
    ...model(),
    columns: body.columns.map((item: { key: string; label: string }) => ({
      ...item,
      key: item.key || item.label.toLowerCase(),
    })),
  }))
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const start = async () => {
  renderWithProviders(
    <TableEntries tableId='t1' onBack={vi.fn()} onBackToSettings={vi.fn()} />,
  )
  return (await screen.findByDisplayValue('A')) as HTMLInputElement
}

it('saves a row changed in place', async () => {
  const cell = await start()
  expect(mocks.list.mock.lastCall![1]).toMatchObject({
    sortBy: '__created',
    sortDesc: false,
  })
  fireEvent.change(cell, { target: { value: 'B' } })
  expect(mocks.updateRow).not.toHaveBeenCalled()
  fireEvent.blur(cell)
  await waitFor(() =>
    expect(mocks.updateRow).toHaveBeenCalledWith('t1', 'r1', {
      code: 'B',
      note: null,
    }),
  )
  expect(await screen.findByDisplayValue('B')).toBeTruthy()
})

it('adds an empty last row with the cursor in it, and saves it once complete', async () => {
  await start()
  fireEvent.click(screen.getByLabelText('Add entry'))
  await waitFor(() =>
    expect(document.activeElement?.getAttribute('data-cell')).toBe('code'),
  )
  const cells = () => screen.getAllByLabelText('Code') as HTMLInputElement[]
  expect(document.activeElement).toBe(cells()[1])

  const note = screen.getAllByLabelText('Note')[1]
  fireEvent.change(note, { target: { value: 'new' } })
  fireEvent.blur(note)
  expect(await screen.findByText('Code is required.')).toBeTruthy()
  expect(mocks.add).not.toHaveBeenCalled()

  fireEvent.change(cells()[1], { target: { value: 'C' } })
  fireEvent.blur(cells()[1])
  await waitFor(() =>
    expect(mocks.add).toHaveBeenCalledWith('t1', { code: 'C', note: 'new' }),
  )
  await waitFor(() =>
    expect(cells().map((cell) => cell.value)).toEqual(['A', 'C']),
  )
  expect(mocks.add).toHaveBeenCalledTimes(1)
})

it('drops a new row nothing was typed in', async () => {
  await start()
  fireEvent.click(screen.getByLabelText('Add entry'))
  await waitFor(() => expect(screen.getAllByLabelText('Code').length).toBe(2))
  fireEvent.blur(screen.getAllByLabelText('Code')[1])
  await waitFor(() => expect(screen.getAllByLabelText('Code').length).toBe(1))
  expect(mocks.add).not.toHaveBeenCalled()
})

it('adds, renames and removes columns', async () => {
  // The API's saved table is the next one changed.
  mocks.table.mockResolvedValue(model())
  await start()
  const labels = () =>
    mocks.updateTable.mock.lastCall?.[1].columns.map(
      (item: { label: string }) => item.label,
    )
  fireEvent.click(screen.getAllByLabelText('Add a column here')[0])
  const name = screen.getByLabelText('New column name')
  fireEvent.change(name, { target: { value: 'Owner' } })
  fireEvent.keyDown(name, { key: 'Enter' })
  await waitFor(() => expect(labels()).toEqual(['Code', 'Owner', 'Note']))
  await waitFor(() =>
    expect(screen.queryByLabelText('New column name')).toBeNull(),
  )

  const code = screen.getAllByLabelText('Column name')[0]
  fireEvent.change(code, { target: { value: 'Codes' } })
  fireEvent.blur(code)
  await waitFor(() => expect(labels()).toEqual(['Codes', 'Note']))

  await waitFor(() =>
    expect(
      (screen.getAllByLabelText('Column name')[0] as HTMLInputElement).disabled,
    ).toBe(false),
  )
  fireEvent.click(screen.getAllByLabelText('Remove column').at(-1)!)
  fireEvent.click(await screen.findByText('Yes, Remove'))
  await waitFor(() => expect(labels()).toEqual(['Code']))
})

it('only shows the rows to people who may only view them', async () => {
  mocks.table.mockResolvedValue(
    model({
      canAdd: false,
      canDelete: false,
      canEdit: false,
      canManage: false,
    }),
  )
  renderWithProviders(
    <TableEntries tableId='t1' onBack={vi.fn()} onBackToSettings={vi.fn()} />,
  )
  expect(await screen.findByText('A')).toBeTruthy()
  for (const label of ['Add a column here', 'Remove column', 'Delete entry'])
    expect(screen.queryByLabelText(label)).toBeNull()
  expect(screen.queryByLabelText('Add entry')).toBeNull()
})

it('keeps the columns of an SLA table, whose rows can be changed', async () => {
  mocks.table.mockResolvedValue({
    ...model(),
    source: { syncIntervalMinutes: 0, type: 'SLA' },
  })
  await start()
  expect(screen.getByLabelText('Add entry')).toBeTruthy()
  expect(screen.getByLabelText('Delete entry')).toBeTruthy()
  for (const label of ['Add a column here', 'Remove column', 'Column name'])
    expect(screen.queryByLabelText(label)).toBeNull()
})

it('only syncs a connected table', async () => {
  mocks.table.mockResolvedValue({
    ...model(),
    source: { syncIntervalMinutes: 0, type: 'GOOGLE_SHEETS' },
  })
  renderWithProviders(
    <TableEntries tableId='t1' onBack={vi.fn()} onBackToSettings={vi.fn()} />,
  )
  expect(await screen.findByText('A')).toBeTruthy()
  expect(screen.getByLabelText('Sync now')).toBeTruthy()
  for (const text of ['Add entry', 'Import'])
    expect(screen.queryByLabelText(text)).toBeNull()
  for (const label of [
    'Add a column here',
    'Add a row here',
    'Delete entry',
    'Remove column',
    'Select entry',
  ])
    expect(screen.queryByLabelText(label)).toBeNull()
})

it('opens an empty popup with a row to fill in', async () => {
  mocks.table.mockResolvedValue({
    ...model(),
    columns: [
      column('code', 'Code'),
      {
        ...column('lines', 'Lines'),
        columns: [column('item', 'Item')],
        type: 'TABLE',
      },
    ],
  })
  await start()
  fireEvent.click(screen.getByText('Add rows'))
  const item = await screen.findByLabelText('Item')
  expect(screen.getByLabelText('Add row')).toBeTruthy()
  fireEvent.change(item, { target: { value: 'Bolt' } })
  // No Save button: leaving the line saves it, with the popup still open.
  expect(screen.queryByText('Save')).toBeNull()
  fireEvent.blur(item)
  await waitFor(() =>
    expect(mocks.updateRow).toHaveBeenCalledWith(
      't1',
      'r1',
      expect.objectContaining({ lines: [{ item: 'Bolt' }] }),
    ),
  )
  expect(screen.getByLabelText('Item')).toBeTruthy()
  fireEvent.click(screen.getByLabelText('Close'))
  await waitFor(() => expect(screen.queryByLabelText('Item')).toBeNull())
})

it('tells how many rows a running import has loaded', async () => {
  mocks.job.mockResolvedValue({
    kind: 'IMPORT',
    rows: 42000,
    status: 'RUNNING',
  })
  await start()
  expect((await screen.findByRole('status')).textContent).toContain('42,000')
})
