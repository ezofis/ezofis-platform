import { describe, expect, it } from 'vitest'
import type { DataTableColumn } from '@/api/v6/dataTables'
import { mergeRows, rowsFromGrid, tableSheets } from './tableRowsFile'

const columns: DataTableColumn[] = [
  { key: 'part', label: 'Part Number', required: false, type: 'TEXT' },
  { key: 'qty', label: 'Qty', required: false, type: 'NUMBER' },
]

describe('rowsFromGrid', () => {
  it('matches headings to columns and skips empty lines and unknown columns', () => {
    const rows = rowsFromGrid(
      [
        ['part number ', 'Qty', 'Other'],
        ['BR-1001', '1,200', 'x'],
        ['', '', 'y'],
      ],
      columns,
    )
    expect(rows).toEqual([{ part: 'BR-1001', qty: 1200 }])
  })

  it('gives no rows when no heading matches', () => {
    expect(rowsFromGrid([['A'], ['1']], columns)).toEqual([])
  })
})

describe('mergeRows', () => {
  const row = (part: string, qty: number) => ({ values: { part, qty } })
  const current = [row('A', 1), row('B', 2)]
  const imported = [
    { part: 'b', qty: 9 },
    { part: 'C', qty: 3 },
  ]
  const merge = (mode: 'APPEND' | 'REPLACE' | 'UPDATE') =>
    mergeRows(
      current,
      imported,
      mode,
      'part',
      (values) => ({ values }) as never,
    ).map((item: { values: Record<string, unknown> }) => item.values.qty)

  it('adds, replaces, or updates the matching lines', () => {
    expect(merge('APPEND')).toEqual([1, 2, 9, 3])
    expect(merge('REPLACE')).toEqual([9, 3])
    expect(merge('UPDATE')).toEqual([1, 9, 3])
  })
})

describe('tableSheets', () => {
  it('puts each table column on its own sheet, led by the key column', () => {
    const columns = [
      { key: 'po', label: 'PO Number', required: true, type: 'TEXT' as const },
      {
        columns: [
          {
            key: 'qty',
            label: 'Qty',
            required: false,
            type: 'NUMBER' as const,
          },
        ],
        key: 'lines',
        label: 'PO Line Item',
        required: false,
        type: 'TABLE' as const,
      },
    ]
    const records = [
      { lines: '[{"qty":2},{"qty":5}]', po: 'PO-1' },
      { lines: null, po: 'PO-2' },
    ]
    const [sheet] = tableSheets(
      columns,
      records,
      (record, key) => record[key as 'lines' | 'po'],
      (count) => `${count} rows`,
    )
    expect(sheet.name).toBe('PO Line Item')
    expect(sheet.headers).toEqual(['PO Number', 'Qty'])
    expect(sheet.data).toEqual([
      ['PO-1', '2'],
      ['PO-1', '5'],
    ])
    expect(sheet.summary.values).toEqual(['2 rows', '0 rows'])
  })
})
