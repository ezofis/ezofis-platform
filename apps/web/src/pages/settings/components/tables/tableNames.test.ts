import { describe, expect, it, vi } from 'vitest'
import { isNameTaken } from './tableNames'

vi.mock('@/api/v6/dataTables', () => ({ listDataTables: vi.fn() }))

describe('isNameTaken', () => {
  const tables = [{ id: '1', name: 'PO Master' }]

  it('ignores case and outer spaces', () => {
    expect(isNameTaken(tables, ' po master ')).toBe(true)
  })

  it('lets a table keep its own name, and a new name through', () => {
    expect(isNameTaken(tables, 'PO Master', '1')).toBe(false)
    expect(isNameTaken(tables, 'PO Master 2')).toBe(false)
    expect(isNameTaken(tables, '  ')).toBe(false)
  })
})
