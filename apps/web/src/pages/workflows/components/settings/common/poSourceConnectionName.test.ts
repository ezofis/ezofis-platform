import { describe, expect, it } from 'vitest'
import { connectionName } from './PoSourceSettings'

const OPTIONS = [
  { id: '83fdc23a-eed1-4e4b-839c-e2b29635c8d2', name: 'AP QUICKBOOKS' },
]

describe('connectionName', () => {
  it('shows the listed name when only the id was saved', () => {
    const saved = {
      id: '83fdc23a-eed1-4e4b-839c-e2b29635c8d2',
      name: '83fdc23a-eed1-4e4b-839c-e2b29635c8d2',
    }
    expect(connectionName(saved, OPTIONS, 'QuickBooks Connection')).toBe(
      'AP QUICKBOOKS',
    )
  })

  it('matches the id without caring about case', () => {
    const saved = { id: '83FDC23A-EED1-4E4B-839C-E2B29635C8D2' }
    expect(connectionName(saved, OPTIONS, 'x')).toBe('AP QUICKBOOKS')
  })

  it('keeps the saved name when the list does not have the connection', () => {
    expect(connectionName({ id: 'other', name: 'Old one' }, OPTIONS, 'x')).toBe(
      'Old one',
    )
    expect(connectionName({ id: 'other' }, [], 'SAP Connection')).toBe(
      'SAP Connection',
    )
  })
})
