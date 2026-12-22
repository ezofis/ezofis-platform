import { readFileSync } from 'node:fs'
import Papa from 'papaparse'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import * as XLSX from 'xlsx'
import type { DataTableColumn } from '@/api/v6/dataTables'
import apSetupPayloads from '../constants/apSetupPayloads.json'
import {
  importPoWorkbook,
  poTableColumns,
  poWorkbookToCsv,
} from './poMasterTable'
import { buildPoMasterTemplateWorkbook } from './poMasterTemplate'

const api = vi.hoisted(() => ({
  createDataTable: vi.fn(),
  importUploadedFile: vi.fn(),
  listDataTables: vi.fn(),
  updateDataTable: vi.fn(),
  getDataTable: vi.fn(),
}))
vi.mock('@/api/v6/dataTables', () => api)

const COLUMNS = poTableColumns(apSetupPayloads.masterFormPayload)

const rowsOf = (csv: string) =>
  Papa.parse<Record<string, string>>(csv, { header: true }).data

const workbookOf = (...sheets: unknown[][][]) => {
  const workbook = XLSX.utils.book_new()
  sheets.forEach((rows, i) =>
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet(rows),
      `Sheet${i + 1}`,
    ),
  )
  return workbook
}

describe('poTableColumns', () => {
  it('has the fields of the PO master form, with the order lines as a list', () => {
    expect(COLUMNS.map((c) => c.label)).toEqual([
      'PO Number',
      'Supplier',
      'Supplier Address',
      'Ship To Address',
      'PO Date',
      'Terms',
      'Due Date',
      'Buyer',
      'PO Amount',
      'Currency',
      'PO Line Item',
    ])
    expect(COLUMNS.filter((c) => c.required).map((c) => c.label)).toEqual([
      'PO Number',
    ])
    expect(COLUMNS.filter((c) => c.isKey).map((c) => c.label)).toEqual([
      'PO Number',
    ])
    const lines = COLUMNS.at(-1)
    expect(lines?.type).toBe('TABLE')
    expect(lines?.columns?.every((c) => c.sourceField === c.label)).toBe(true)
  })
})

describe('poWorkbookToCsv', () => {
  it('joins the demo workbook: every PO with its own lines', () => {
    const file = readFileSync('src/assets/PO Master.xlsx')
    const rows = rowsOf(poWorkbookToCsv(XLSX.read(file), COLUMNS))
    expect(rows).toHaveLength(21)
    expect(rows[0]).toMatchObject({
      'Currency': 'CAD',
      'PO Amount': '463.21',
      'PO Date': '2026-06-01',
      'PO Number': 'PO-900001',
    })
    const lines = rows.map((r) => JSON.parse(r['PO Line Item']))
    expect(lines.flat()).toHaveLength(50)
    expect(lines[0][0]).toMatchObject({
      'Line': '1',
      'Part Number': 'BR-1001',
      'Quantity': '8',
      'Unit Cost': '26.24',
    })
  })

  it('reads the template we hand out', () => {
    const rows = rowsOf(
      poWorkbookToCsv(buildPoMasterTemplateWorkbook(), COLUMNS),
    )
    expect(rows.map((r) => JSON.parse(r['PO Line Item']).length)).toEqual([
      2, 1,
    ])
  })

  it('accepts a file without lines and skips rows without a PO number', () => {
    const csv = poWorkbookToCsv(
      workbookOf([
        ['PO Number', 'Supplier'],
        ['PO-1', 'Acme, Inc. "North"'],
        ['', 'No number'],
      ]),
      COLUMNS,
    )
    expect(rowsOf(csv)).toEqual([
      {
        'PO Line Item': '[]',
        'PO Number': 'PO-1',
        'Supplier': 'Acme, Inc. "North"',
      },
    ])
  })

  it('refuses a file without PO numbers or without orders', () => {
    expect(() =>
      poWorkbookToCsv(workbookOf([['Name'], ['x']]), COLUMNS),
    ).toThrow()
    expect(() =>
      poWorkbookToCsv(workbookOf([['PO Number']]), COLUMNS),
    ).toThrow()
  })
})

describe('importPoWorkbook', () => {
  const table = (columns: DataTableColumn[]) => ({
    access: [],
    columns: columns.map((c) => ({ ...c, key: c.label.toLowerCase() })),
    description: null,
    id: 't-1',
    name: 'PO Master',
    source: { type: 'MANUAL' },
  })
  const file = {
    arrayBuffer: () =>
      Promise.resolve(
        XLSX.write(buildPoMasterTemplateWorkbook(), {
          bookType: 'xlsx',
          type: 'array',
        }),
      ),
  } as File

  beforeEach(() => {
    vi.clearAllMocks()
    api.importUploadedFile.mockResolvedValue({ imported: 2 })
  })

  it('sends one CSV with each column mapped by its label', async () => {
    api.getDataTable.mockResolvedValue(table(COLUMNS))
    expect(await importPoWorkbook('t-1', file, 'APPEND')).toBe(2)
    expect(api.updateDataTable).not.toHaveBeenCalled()
    const [id, body] = api.importUploadedFile.mock.calls[0]
    expect(id).toBe('t-1')
    expect(body.mode).toBe('APPEND')
    expect(body.mapping).toContainEqual({
      columnKey: 'po line item',
      sourceField: 'PO Line Item',
    })
    // Not in the file: not mapped.
    expect(
      body.mapping.some(
        (m: { columnKey: string }) => m.columnKey === 'due date',
      ),
    ).toBe(false)
  })

  it('prepares a table made by hand, so its order lines are not lost', async () => {
    const byHand = table(
      COLUMNS.map((c) =>
        c.columns
          ? {
              ...c,
              columns: c.columns.map((i) => ({ ...i, sourceField: null })),
            }
          : c,
      ),
    )
    api.getDataTable.mockResolvedValue(byHand)
    api.updateDataTable.mockImplementation((_id, body) =>
      Promise.resolve({ ...byHand, columns: body.columns }),
    )
    await importPoWorkbook('t-1', file, 'REPLACE')
    const saved = api.updateDataTable.mock.calls[0][1].columns.at(-1)
    expect(saved.columns[0].sourceField).toBe('Line')
  })
})
