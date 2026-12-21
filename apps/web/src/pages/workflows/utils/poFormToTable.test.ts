import { i18n } from '@lingui/core'
import Papa from 'papaparse'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  copyPoFormToTable,
  fieldsReading,
  formFieldsOf,
  poEntriesToTable,
} from './poFormToTable'

const api = vi.hoisted(() => ({
  createDataTable: vi.fn(),
  deleteDataTable: vi.fn(),
  importUploadedFile: vi.fn(),
  listDataTables: vi.fn(),
  updateDataTable: vi.fn(),
  getDataTable: vi.fn(),
  getForm: vi.fn(),
  getFormEntries: vi.fn(),
}))
vi.mock('@/api/v6/dataTables', () => api)
vi.mock('@/api/requests/requests', () => ({
  requestApi: { getForm: api.getForm },
}))
vi.mock('@/api/form/form', () => ({
  default: { getFormEntries: api.getFormEntries },
}))

const FORM = {
  formJson: JSON.stringify({
    panels: [
      {
        fields: [
          { id: 'h', label: 'Purchase order', type: 'HEADING' },
          { id: 'po', label: 'PO Number', type: 'SHORT_TEXT' },
          { id: 'amt', label: 'PO Amount', type: 'NUMBER' },
          { id: 'due', label: 'Due Date', type: 'DATE' },
          { id: 'cur', label: 'Currency', type: 'SINGLE_SELECT' },
          {
            id: 'lines',
            label: 'PO Line Item',
            type: 'TABLE',
            settings: {
              specific: {
                tableColumns: [
                  { id: 'part', label: 'Part Number', type: 'SHORT_TEXT' },
                  { id: 'qty', label: 'Quantity', type: 'NUMBER' },
                ],
              },
            },
          },
        ],
      },
    ],
  }),
  name: 'PO Master',
}

const ENTRIES = [
  {
    amt: '1,200.50',
    cur: '["USD"]',
    due: '2026-12-01T00:00:00Z',
    item_id: 'a',
    lines: '[{"part":"BR-1, A","qty":"8"},{"part":"","qty":""}]',
    po: 'PO-1',
  },
  { amt: 300, cur: 'INR', item_id: 'b', lines: null, po: 'PO-2' },
  { amt: 5, item_id: 'c', po: ' ' },
]

const rowsOf = (csv: string) =>
  Papa.parse<Record<string, string>>(csv, { header: true }).data

beforeAll(() => {
  i18n.loadAndActivate({ locale: 'en', messages: {} })
})

describe('poEntriesToTable', () => {
  it('turns fields into columns and entries into rows, order lines included', () => {
    const { columns, csv, rows, skipped } = poEntriesToTable(
      formFieldsOf(FORM),
      ENTRIES,
    )
    expect(columns.map((c) => [c.label, c.type])).toEqual([
      ['PO Number', 'TEXT'],
      ['PO Amount', 'NUMBER'],
      ['Due Date', 'DATE'],
      ['Currency', 'TEXT'],
      ['PO Line Item', 'TABLE'],
    ])
    expect([rows, skipped]).toEqual([2, 1])
    const [first, second] = rowsOf(csv)
    expect(first).toMatchObject({
      'Currency': 'USD',
      'Due Date': '2026-12-01',
      'PO Amount': '1200.50',
      'PO Number': 'PO-1',
    })
    expect(JSON.parse(first['PO Line Item'])).toEqual([
      { 'Part Number': 'BR-1, A', 'Quantity': '8' },
    ])
    expect(second['PO Line Item']).toBe('[]')
  })

  it('keeps a value that is no number or date, as text', () => {
    const { columns, csv } = poEntriesToTable(formFieldsOf(FORM), [
      {
        amt: 'TBC',
        due: 'next week',
        lines: [{ part: 'X', qty: '2 boxes' }],
        po: 'PO-1',
      },
    ])
    expect(columns.map((c) => c.type)).toEqual([
      'TEXT',
      'TEXT',
      'TEXT',
      'TEXT',
      'TABLE',
    ])
    expect(columns.at(-1)?.columns?.[1].type).toBe('TEXT')
    expect(rowsOf(csv)[0]['PO Amount']).toBe('TBC')
  })

  it('gives two fields with one label their own column', () => {
    const { csv } = poEntriesToTable(
      [
        { id: 'po', label: 'PO Number' },
        { id: 'x', label: 'Note' },
        { id: 'y', label: 'note' },
      ],
      [{ po: 'PO-1', x: 'one', y: 'two' }],
    )
    expect(rowsOf(csv)[0]).toMatchObject({ 'Note': 'one', 'note (2)': 'two' })
  })

  it('refuses a form without a PO Number field', () => {
    expect(() => poEntriesToTable([{ id: 'x', label: 'Name' }], [])).toThrow(
      'PO Number',
    )
  })
})

describe('copyPoFormToTable', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    api.getForm.mockResolvedValue(FORM)
    api.listDataTables.mockResolvedValue([])
    api.createDataTable.mockResolvedValue({ id: 't1' })
    api.deleteDataTable.mockResolvedValue(undefined)
    api.getDataTable.mockResolvedValue({
      columns: [{ key: 'po_number', label: 'PO Number' }],
    })
    api.getFormEntries.mockImplementation(
      async (_id: string, page: number) => ({
        data: { entries: [ENTRIES[page - 1]], meta: { totalItems: 2 } },
      }),
    )
    api.importUploadedFile.mockResolvedValue({ imported: 2 })
  })

  it('reads every page and imports the rows', async () => {
    expect(await copyPoFormToTable('f1')).toEqual({
      name: 'PO Master',
      reused: false,
      rows: 2,
      skipped: 0,
      tableId: 't1',
    })
    expect(api.getFormEntries).toHaveBeenCalledTimes(2)
    expect(api.importUploadedFile.mock.calls[0][1].mapping).toEqual([
      { columnKey: 'po_number', sourceField: 'PO Number' },
    ])
  })

  it('removes the table again when rows are missing', async () => {
    api.importUploadedFile.mockResolvedValue({ imported: 1 })
    await expect(copyPoFormToTable('f1')).rejects.toThrow('Only 1 of 2')
    expect(api.deleteDataTable).toHaveBeenCalledWith('t1', true)
  })

  it('creates nothing when the entries cannot all be read', async () => {
    api.getFormEntries.mockResolvedValue({ data: null, error: 'Network' })
    await expect(copyPoFormToTable('f1')).rejects.toThrow()
    expect(api.createDataTable).not.toHaveBeenCalled()
  })

  it('uses the table of an earlier move', async () => {
    api.listDataTables.mockResolvedValue([
      { id: 't0', name: 'po master', rowCount: 7, sourceType: 'MANUAL' },
    ])
    expect(await copyPoFormToTable('f1')).toMatchObject({
      reused: true,
      rows: 7,
      tableId: 't0',
    })
    expect(api.createDataTable).not.toHaveBeenCalled()
  })
})

it('fieldsReading names the fields that take values from the old form', () => {
  const field = (label: string, masterFormId?: string) => ({
    label,
    settings: { specific: { masterFormId } },
  })
  const form = {
    formJson: {
      panels: [
        {
          fields: [
            field('Vendor', 'F1'),
            field('Other', 'f2'),
            {
              label: 'Lines',
              settings: { specific: { tableColumns: [field('Item', 'f1')] } },
            },
          ],
        },
      ],
    },
  }
  expect(fieldsReading(form, 'f1')).toEqual(['Vendor', 'Item'])
})
