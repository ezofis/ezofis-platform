import { describe, expect, it } from 'vitest'
import { foundLine } from './mockSearch'

describe('foundLine', () => {
  it('spaces a column name', () => {
    expect(
      foundLine({ field: 'EmployeeID', kind: 'field', value: 'EMP-003' }, []),
    ).toContain('Employee ID: EMP-003')
  })
})
