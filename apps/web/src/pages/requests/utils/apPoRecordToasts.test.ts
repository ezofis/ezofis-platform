import { describe, expect, it } from 'vitest'
import { poLabel } from './apPoRecordToasts'

describe('poLabel', () => {
  it('adds PO in front of a bare number', () => {
    expect(poLabel('1005')).toBe('PO 1005')
    expect(poLabel('AUTO-0003')).toBe('PO AUTO-0003')
    expect(poLabel('POLAR-9')).toBe('PO POLAR-9')
  })

  it('keeps a number that already starts with PO (no "PO PO")', () => {
    expect(poLabel('PO-1001')).toBe('PO-1001')
    expect(poLabel('PO 1001')).toBe('PO 1001')
    expect(poLabel('po1234')).toBe('po1234')
    expect(poLabel('P.O. 77')).toBe('P.O. 77')
  })
})
