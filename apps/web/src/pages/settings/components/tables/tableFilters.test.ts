import { describe, expect, it } from 'vitest'
import type { DataTableColumn } from '@/api/v6/dataTables'
import { buildColumnFilters, dateRangeOf } from './tableFilters'

const column = (
  key: string,
  type: DataTableColumn['type'],
): DataTableColumn => ({
  key,
  label: key,
  required: false,
  sourceField: null,
  type,
})

describe('dateRangeOf', () => {
  const now = new Date(2026, 11, 18) // Fri 18 Dec 2026

  it('covers presets', () => {
    expect(dateRangeOf('today', now)).toEqual({
      from: '2026-12-18',
      to: '2026-12-18',
    })
    expect(dateRangeOf('this_month', now)).toEqual({
      from: '2026-12-01',
      to: '2026-12-31',
    })
    expect(dateRangeOf('last_month', now)).toEqual({
      from: '2026-11-01',
      to: '2026-11-30',
    })
    expect(dateRangeOf('this_week', now)).toEqual({
      from: '2026-12-13',
      to: '2026-12-19',
    })
  })

  it('reads a custom range', () => {
    expect(dateRangeOf('custom:2026-12-01_2026-12-10', now)).toEqual({
      from: '2026-12-01',
      to: '2026-12-10',
    })
  })
})

describe('buildColumnFilters', () => {
  const columns = [
    column('supplier', 'TEXT'),
    column('total', 'NUMBER'),
    column('paid', 'BOOLEAN'),
    column('poDate', 'DATE'),
  ]

  it('maps each column type to its filter', () => {
    expect(
      buildColumnFilters(columns, {
        paid: 'true',
        poDate: 'custom:2026-12-01_2026-12-31',
        supplier: ' Everest ',
        total: 'custom:-5-100',
      }),
    ).toEqual([
      { contains: 'Everest', key: 'supplier' },
      { from: '-5', key: 'total', to: '100' },
      { exact: 'true', key: 'paid' },
      { from: '2026-12-01', key: 'poDate', to: '2026-12-31' },
    ])
  })

  it('skips empty values', () => {
    expect(buildColumnFilters(columns, { supplier: '' })).toEqual([])
  })
})
