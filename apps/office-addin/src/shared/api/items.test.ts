import { formatDate, hasMorePages, itemSummary, type RepositoryItem } from './items'

const item = (over: Partial<RepositoryItem> = {}): RepositoryItem => ({
  id: 'i1',
  fileName: 'Invoice_5105663929.pdf',
  fileVersion: 1,
  documentType: 'Invoice',
  supplier: 'Velotics Inc.',
  status: 'Approved',
  documentDate: '2026-12-02T00:00:00',
  hasFilePath: true,
  fields: null,
  ...over,
})

describe('items helpers', () => {
  it('formats API dates as dd-MM-yyyy', () => {
    expect(formatDate('2026-12-02T00:00:00')).toBe('02-12-2026')
    expect(formatDate('not a date')).toBe('')
  })

  it('builds the result summary and skips empty parts', () => {
    expect(itemSummary(item())).toBe('Invoice · Velotics Inc. · 02-12-2026')
    expect(itemSummary(item({ supplier: null, documentDate: null }))).toBe('Invoice')
  })

  it('knows when another page exists', () => {
    expect(hasMorePages({ items: [], page: 1, pageSize: 25, totalCount: 26 })).toBe(true)
    expect(hasMorePages({ items: [], page: 2, pageSize: 25, totalCount: 50 })).toBe(false)
    // Total not counted: a full page means there may be more.
    expect(hasMorePages({ items: Array(25).fill(item()), page: 1, pageSize: 25, totalCount: -1 })).toBe(true)
    expect(hasMorePages({ items: [item()], page: 1, pageSize: 25, totalCount: -1 })).toBe(false)
  })
})
