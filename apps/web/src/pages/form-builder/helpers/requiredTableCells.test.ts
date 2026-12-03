import { describe, expect, it } from 'vitest'
import { getRequiredTableCells, getTableFieldErrors } from './runtimeValidation'

const col = (
  id: string,
  validation: Record<string, unknown> = {},
  general: Record<string, unknown> = {},
) => ({
  id,
  label: id,
  name: id,
  type: 'SHORT_TEXT',
  settings: { general, specific: {}, validation },
})

const required = { fieldRule: 'REQUIRED' }

const table = (columns: unknown[], specific: Record<string, unknown> = {}) => ({
  id: 'openings',
  label: 'Openings',
  type: 'TABLE',
  settings: { specific: { ...specific, tableColumns: columns } },
})

const fromCount = { rowCountFieldId: 'count', rowsType: 'FROM_FIELD' }

describe('getRequiredTableCells', () => {
  const openings = table([col('size', required), col('note')], fromCount)

  it('lists each empty required cell, row by row', () => {
    const rows = [{ size: '36' }, { note: 'left' }]
    expect(getRequiredTableCells(openings, rows, { count: 2 })).toEqual({
      missing: ['Row 2: size is required and cannot be empty'],
      missingRows: [{ columns: ['size'], rowIndex: 1 }],
      requiredCount: 2,
    })
  })

  it('asks for the blank row of an untouched table', () => {
    expect(
      getRequiredTableCells(openings, undefined, { count: 1 }).missing,
    ).toEqual(['Row 1: size is required and cannot be empty'])
  })

  it('asks for nothing while a "From a field" table has no rows', () => {
    for (const count of [undefined, '', 0]) {
      expect(getRequiredTableCells(openings, [], { count })).toEqual({
        missing: [],
        missingRows: [],
        requiredCount: 0,
      })
    }
  })

  it('skips hidden, read-only and rule-locked columns', () => {
    const columns = [
      col('type', {
        readonlySettings: [
          { controls: ['custom'], id: 'lock', notEqual: true, value: 'Other' },
        ],
      }),
      col('custom', required),
      col('hidden', required, { visibility: 'HIDDEN' }),
      col('locked', required, { visibility: 'READ_ONLY' }),
    ]
    const field = table(columns)
    expect(getRequiredTableCells(field, [{ type: '36' }]).missing).toEqual([])
    expect(getRequiredTableCells(field, [{ type: 'Other' }]).missing).toEqual([
      'Row 1: custom is required and cannot be empty',
    ])
    expect(
      getTableFieldErrors([{ fields: [field], id: 'p1' }], {
        openings: [{ type: '36' }],
      }),
    ).toEqual([])
  })
})
