import type { FilterField, RepositoryItem } from '../api/items'
import { DOC_DATE, fieldKind, localRanges, matchesRanges, pillValue, presetRange, queryParts, splitFields, type FilterState } from './filterState'

const f = (name: string, dataType: string): FilterField => ({ name, sqlColumnName: name.replace(/\s/g, ''), dataType })
const fields = [f('PO number', 'SHORT_TEXT'), f('Due date', 'DATE'), f('Amount', 'CURRENCY_AMOUNT'), f('Status', 'SINGLE_SELECT'), f('Supplier', 'SHORT_TEXT')]

const item = (fieldsOf: Record<string, unknown>): RepositoryItem => ({
  id: 'a', fileName: 'x.pdf', fileVersion: 1, documentType: 'Invoice', supplier: null, status: null, documentDate: null, hasFilePath: true, fields: fieldsOf,
})

describe('Find filters (V6 pattern)', () => {
  it('knows list, date and number fields', () => {
    expect(fields.map(fieldKind)).toEqual(['list', 'date', 'number', 'list', 'list'])
  })

  it('shows no field pills at first (only Repository and Document date); a field set from More filters gets its pill', () => {
    const none: FilterState = { values: {}, ranges: {} }
    expect(splitFields(fields, none).pills).toEqual([])
    expect(splitFields(fields, none).more.map((x) => x.name)).toEqual(['PO number', 'Status', 'Supplier', 'Due date', 'Amount'])
    const set: FilterState = { values: { Status: ['Verifier'] }, ranges: { Amount: { from: '100', to: '' } } }
    expect(splitFields(fields, set).pills.map((x) => x.name)).toEqual(['Status', 'Amount'])
    expect(splitFields(fields, set).more.map((x) => x.name)).toEqual(['PO number', 'Supplier', 'Due date'])
  })

  it('turns V6 date presets into day ranges', () => {
    const today = new Date(2026, 11, 9) // Wednesday 9 Dec 2026
    expect(presetRange('today', today)).toMatchObject({ from: '2026-12-09', to: '2026-12-09' })
    expect(presetRange('this_week', today)).toMatchObject({ from: '2026-12-06', to: '2026-12-12' })
    expect(presetRange('next_7_days', today)).toMatchObject({ from: '2026-12-09', to: '2026-12-15' })
    expect(presetRange('this_month', today)).toMatchObject({ from: '2026-12-01', to: '2026-12-31' })
    expect(presetRange('last_month', today)).toMatchObject({ from: '2026-11-01', to: '2026-11-30' })
  })

  it('labels active pills', () => {
    const s: FilterState = {
      values: { Status: ['Verifier'], Supplier: ['A', 'B'] },
      ranges: { 'Due date': { from: '2026-12-01', to: '2026-12-31' }, Amount: { from: '100', to: '' }, [DOC_DATE.name]: { from: '', to: '', preset: 'this_month' } },
    }
    expect(pillValue(s, fields[3]!)).toBe('Verifier')
    expect(pillValue(s, fields[4]!)).toBe('2 selected')
    expect(pillValue(s, fields[1]!)).toBe('01-12-2026 – 31-12-2026')
    expect(pillValue(s, fields[2]!)).toBe('from 100')
    expect(pillValue(s, DOC_DATE)).toBe('This month')
  })

  it('sends several values per field and the document date to the API; other ranges are checked on the rows', () => {
    const s: FilterState = {
      values: { Status: ['Verifier', 'Approved'], Supplier: [] },
      ranges: { [DOC_DATE.name]: { from: '2026-12-01', to: '2026-12-31' }, Amount: { from: '100', to: '500' }, 'Due date': { from: '2027-01-01', to: '' } },
    }
    expect(queryParts(s)).toEqual({ filters: { Status: ['Verifier', 'Approved'] }, dateFrom: '2026-12-01', dateTo: '2026-12-31' })
    const ranges = localRanges(s)
    expect(ranges.map(([n]) => n)).toEqual(['Amount', 'Due date'])
    expect(matchesRanges(item({ Amount: '408.60', Duedate: '2027-01-16T00:00:00' }), ranges, fields)).toBe(true)
    expect(matchesRanges(item({ Amount: '1,200.00', Duedate: '2027-01-16' }), ranges, fields)).toBe(false)
    expect(matchesRanges(item({ Amount: '408.60', Duedate: '2026-12-20' }), ranges, fields)).toBe(false)
    expect(matchesRanges(item({ Duedate: '2027-01-16' }), ranges, fields)).toBe(false)
  })
})
