// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { renderWithProviders } from '@/test-utils/renderWithProviders'
import {
  applyAiDraft,
  connectSource,
  emptySession,
  newChatColumn,
  pastedCellsFile,
  requestedSource,
  requestSubject,
  rowsToFile,
  toTableDraft,
} from './tableChat'

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  draft: vi.fn(),
  importFile: vi.fn(),
  preview: vi.fn(),
  previewSource: vi.fn(),
  saved: vi.fn(),
  toast: vi.fn(),
}))

vi.mock('@/components/base/icon/Icon', () => ({ default: () => null }))
vi.mock('@/components/base/HelpHint', () => ({ default: () => null }))
vi.mock('@/components/base/toast/showToast', () => ({ default: mocks.toast }))
vi.mock('@/api/v6/user', () => ({
  getGroups: async () => ({ data: [] }),
  getUsers: async () => ({ data: [] }),
}))
vi.mock('@/api/v6/dataTables', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createDataTable: mocks.create,
  draftTableWithAi: mocks.draft,
  importUploadedFile: mocks.importFile,
  previewSource: mocks.previewSource,
  previewUploadedFile: mocks.preview,
  listDataTableProviders: async () => [
    {
      available: true,
      code: 'QUICKBOOKS',
      entities: [
        { id: 'Customer', label: 'Customers' },
        { id: 'Vendor', label: 'Vendors' },
      ],
      kind: 'RECORDS',
      name: 'QuickBooks',
    },
  ],
  listSourceConnectors: async () => [
    {
      connected: true,
      createdAtUtc: '',
      email: '',
      id: 'q1',
      name: 'Books',
      status: 'connected',
    },
  ],
}))

import TableCreate from './TableCreate'

const NEW_TABLE = {
  clearRows: false,
  columns: [
    { id: null, label: 'Name', type: 'TEXT' },
    { id: null, label: 'Email', type: 'EMAIL' },
  ],
  description: '',
  name: 'Vendor list',
  reply: 'Here is your vendor list.',
  rows: [],
  thinking: ['Vendors need contact details.'],
}

const start = () =>
  renderWithProviders(
    <TableCreate
      onBackToSettings={() => {}}
      onCancel={() => {}}
      onSaved={mocks.saved}
    />,
  )
const say = (box: string, text: string) => {
  const input = screen.getByLabelText(box)
  fireEvent.change(input, { target: { value: text } })
  fireEvent.keyDown(input, { key: 'Enter' })
}
const heading = (name: string) => screen.queryByRole('button', { name })

beforeEach(() => {
  Element.prototype.scrollTo = (() => {}) as never
  mocks.draft.mockResolvedValue(NEW_TABLE)
  mocks.create.mockResolvedValue({
    columns: [{ key: 'name' }, { key: 'email' }],
    id: 't1',
  })
})
afterEach(() => {
  cleanup()
  vi.resetAllMocks()
})

it('makes the table from the chat, changes it, undoes, and creates it', async () => {
  start()
  say('Describe your table', 'Vendor list')
  await screen.findByText('Here is your vendor list.')
  expect(heading('Email')).toBeTruthy()

  const sent = () => mocks.draft.mock.lastCall![0]
  mocks.draft.mockImplementation(async () => ({
    ...NEW_TABLE,
    columns: [{ ...sent().columns[0], label: 'Vendor name' }],
    reply: 'Removed the email.',
    rows: [{ 'Vendor name': 'Northwind' }],
  }))
  say('Message', 'remove email')
  await screen.findByText('Removed the email.')
  expect(sent().name).toBe('Vendor list')
  expect(sent().history).toHaveLength(2)
  expect(heading('Email')).toBeNull()
  expect(heading('Vendor name')).toBeTruthy()

  fireEvent.click(screen.getByText('Undo this change'))
  expect(heading('Email')).toBeTruthy()

  expect(mocks.create).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText('Create table'))
  await waitFor(() => expect(mocks.saved).toHaveBeenCalledTimes(1))
  const body = mocks.create.mock.calls[0][0]
  expect(body.name).toBe('Vendor list')
  expect(body.columns).toHaveLength(2)
  expect(body.columns[0]).not.toHaveProperty('id')
  expect(mocks.importFile).not.toHaveBeenCalled()
})

it('adds typed rows with the table, and says so when they fail', async () => {
  start()
  say('Describe your table', 'Vendor list')
  await screen.findByText('Here is your vendor list.')
  fireEvent.click(screen.getByText('Add row'))
  fireEvent.change(screen.getByLabelText('Name row 1'), {
    target: { value: 'North, "wind"' },
  })
  mocks.importFile.mockRejectedValue(new Error('Import failed.'))
  fireEvent.click(screen.getByText('Create table'))
  await waitFor(() => expect(mocks.saved).toHaveBeenCalledTimes(1))
  expect(mocks.importFile.mock.calls[0][1].mapping).toEqual([
    { columnKey: 'name', sourceField: 'Name' },
    { columnKey: 'email', sourceField: 'Email' },
  ])
  expect(mocks.toast.mock.lastCall![0].variant).toBe('error')
})

it('needs a table name, and can try again when the AI does not answer', async () => {
  mocks.draft.mockRejectedValueOnce(new Error('The AI service is down.'))
  start()
  say('Describe your table', 'Vendor list')
  await screen.findByText('The AI service is down.')
  fireEvent.click(screen.getByText('Try again'))
  await screen.findByText('Here is your vendor list.')
  expect(screen.queryByText('The AI service is down.')).toBeNull()
  expect(mocks.draft.mock.lastCall![0].history).toEqual([])

  fireEvent.change(screen.getByLabelText('Table Name'), {
    target: { value: ' ' },
  })
  fireEvent.click(screen.getByText('Create table'))
  expect(screen.getByRole('alert').textContent).toBe('Enter a table name.')
  expect(mocks.create).not.toHaveBeenCalled()
})

it('Build Manually opens the wizard with the chat’s table, with no way back', async () => {
  start()
  say('Describe your table', 'Vendor list')
  await screen.findByText('Here is your vendor list.')
  fireEvent.click(screen.getByText('Build Manually'))
  expect(await screen.findByDisplayValue('Vendor list')).toBeTruthy()
  expect(screen.queryByText('Back to chat')).toBeNull()
})

it('sets columns up from cells pasted from Excel', async () => {
  mocks.preview.mockResolvedValue({
    fields: [
      { name: 'Code', sample: 'A1', type: 'TEXT' },
      { name: 'Amount', sample: '5', type: 'NUMBER' },
    ],
    rowCount: 1,
    sampleRows: [{ Amount: '5', Code: 'A1' }],
  })
  start()
  say('Describe your table', 'Code\tAmount\nA1\t5')
  await screen.findByText('A1')
  expect(mocks.draft).not.toHaveBeenCalled()
  expect(heading('Amount')).toBeTruthy()
})

it('keeps the same columns, and hands rows over as a file with unique headings', async () => {
  const table = emptySession().table
  const name = newChatColumn('Name')
  const after = applyAiDraft(
    { ...table, columns: [name] },
    {
      ...NEW_TABLE,
      columns: [
        { id: null, label: 'Code', type: 'TEXT' },
        { id: name.id, label: 'Full name', type: 'TEXT' },
      ],
      rows: [{ 'Full name': 'Ana', 'Other': 'x' }],
    },
  )
  expect(after.columns[1].id).toBe(name.id)
  expect(after.rows[0].values).toEqual({ [name.id]: 'Ana' })

  const twins = {
    ...after,
    columns: after.columns.map((column) => ({ ...column, label: 'Name' })),
    keepRows: true,
  }
  expect([...rowsToFile(twins, 'r.csv')!.headers.values()]).toEqual([
    'Name',
    'Name 2',
  ])
  expect(toTableDraft(twins, 'r.csv').columns[1].sourceField).toBe('Name 2')
  expect(pastedCellsFile('add a, b\nand c', 'p.csv')).toBeNull()
})

it('says what it is thinking about, then shows how it got there', async () => {
  let reply: (draft: typeof NEW_TABLE) => void = () => {}
  mocks.draft.mockReturnValue(new Promise((resolve) => (reply = resolve)))
  start()
  say('Describe your table', 'i need to create the table for the hr documents')
  expect((await screen.findByRole('status')).textContent).toContain(
    'Analyzing your HR documents requirements',
  )
  reply(NEW_TABLE)
  fireEvent.click(await screen.findByText(/Thought for/))
  expect(screen.getByText('Vendors need contact details.')).toBeTruthy()
  expect(screen.queryByRole('status')).toBeNull()
})

it('finds what a message is about', () => {
  expect(
    requestSubject(
      'in this column i need to add the column for the Employee code',
    ),
  ).toBe('Employee code')
  expect(requestSubject('Add a status column and remove email')).toBe('status')
  expect(requestSubject('rename Expiry Date to Valid until')).toBe(
    'Expiry Date',
  )
  expect(requestSubject('')).toBe('')
})

it('connects the source the person names, and creates a synced table', async () => {
  mocks.previewSource.mockResolvedValue({
    fields: [
      { name: 'Id', sample: '1', type: 'TEXT' },
      { name: 'DisplayName', sample: 'Northwind', type: 'TEXT' },
      { name: 'Fax', sample: null, type: 'PHONE' },
    ],
    rowCount: 42,
    sampleRows: [{ DisplayName: 'Northwind', Id: '1' }],
  })
  start()
  say('Describe your table', 'table for my quick books vendors data')
  await screen.findAllByText('Books')
  fireEvent.click(screen.getByText('Use this data'))
  await waitFor(() => expect(mocks.previewSource).toHaveBeenCalled())
  expect(mocks.previewSource.mock.lastCall![0]).toMatchObject({
    connectorId: 'q1',
    entity: 'Vendor',
    type: 'QUICKBOOKS',
  })
  await screen.findByText(/Connected to QuickBooks: 42 records/)
  expect(mocks.draft).not.toHaveBeenCalled()
  expect(heading('Display Name')).toBeTruthy()
  expect(heading('Fax')).toBeNull()

  fireEvent.click(screen.getByText('Create table'))
  await waitFor(() => expect(mocks.saved).toHaveBeenCalledTimes(1))
  const body = mocks.create.mock.calls[0][0]
  expect(body.source).toMatchObject({ connectorId: 'q1', entity: 'Vendor' })
  expect(body.columns).toMatchObject([{ sourceField: 'DisplayName' }])
  expect(mocks.importFile).not.toHaveBeenCalled()
})

it('asks the AI when the person does not want to connect', async () => {
  start()
  say('Describe your table', 'hr documents with the quick books data')
  fireEvent.click(await screen.findByText('Continue without connecting'))
  await screen.findByText('Here is your vendor list.')
  expect(mocks.draft.mock.lastCall![0].history).toEqual([])
  expect(screen.queryByText('Use this data')).toBeNull()
})

it('knows when a message asks for a connection', () => {
  const { table } = emptySession()
  expect(requestedSource('vendors from QuickBooks', table)).toBe('QUICKBOOKS')
  expect(requestedSource('vendor list', table)).toBeNull()
  // SAP is not offered for a new table.
  expect(requestedSource('purchase orders from SAP', table)).toBeNull()
  const started = { ...table, columns: [newChatColumn('Name')] }
  expect(requestedSource('add a QuickBooks ID column', started)).toBeNull()
  expect(requestedSource('connect my google sheet', started)).toBe(
    'GOOGLE_SHEETS',
  )

  const settings = {
    connectorId: 'q1',
    entity: 'Vendor',
    filePath: null,
    sheetName: null,
    syncIntervalMinutes: 0,
    type: 'QUICKBOOKS' as const,
  }
  const after = connectSource(
    started,
    settings,
    { fields: [{ name: 'Name', sample: 'A', type: 'TEXT' }], rowCount: 1 },
    'QuickBooks Vendor',
  )
  // The columns already made are kept and read the fields that match.
  expect(after.columns).toMatchObject([
    { id: started.columns[0].id, sourceField: 'Name' },
  ])
  expect(requestedSource('a column for the QuickBooks ID', after)).toBeNull()
  expect(requestedSource('can i connect the quickbooks?', after)).toBe(
    'QUICKBOOKS',
  )
  expect(toTableDraft(after, 'r.csv').source).toBe(settings)

  const onSap = connectSource(
    started,
    { ...settings, entity: 'PurchaseOrder', type: 'SAP_XSUAA' },
    { fields: [], rowCount: 0 },
    'SAP',
  )
  expect(requestedSource('reconnect sap', onSap)).toBe('SAP_XSUAA')
})

it('hides Undo once the chat moves on, and keeps the table when not connecting', async () => {
  start()
  say('Describe your table', 'vendor list')
  await screen.findByText('Undo this change')
  say('Message', 'can i connect the quickbooks for the table?')
  fireEvent.click(await screen.findByText('Continue without connecting'))
  expect(screen.queryByText('Undo this change')).toBeNull()
  expect(mocks.draft).toHaveBeenCalledTimes(1)
  // The connection can still be made.
  fireEvent.click(screen.getByText('Connect'))
  expect(await screen.findByText('Use this data')).toBeTruthy()
})

it('offers a status column only while there is none', async () => {
  start()
  say('Describe your table', 'Vendor list')
  await screen.findByText('Here is your vendor list.')
  mocks.draft.mockResolvedValue({
    ...NEW_TABLE,
    columns: [
      ...NEW_TABLE.columns,
      { id: null, label: 'Vendor Status', type: 'TEXT' },
    ],
    reply: 'Added the status.',
  })
  fireEvent.click(screen.getByText('Add a status column'))
  await screen.findByText('Added the status.')
  expect(screen.getByText('Suggest more columns')).toBeTruthy()
  expect(
    screen.queryByRole('button', { name: 'Add a status column' }),
  ).toBeNull()
})
