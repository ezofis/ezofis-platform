import type { FormField } from './save'
import { saveAsLabel } from '../screens/SaveScreen'
import { itemFieldValues, lastSavedBy } from './itemValues'

const field = (name: string, sqlColumnName: string, kind: FormField['kind'] = 'text'): FormField => ({
  name,
  sqlColumnName,
  dataType: 'SHORT_TEXT',
  label: name,
  kind,
  required: false,
  options: [],
})

describe('Word save rules', () => {
  it('reads the stored values of an EZOFIS document into the form', () => {
    const fields = [field('Document Type', 'document_type'), field('Start date', 'StartDate', 'date'), field('Supplier', 'supplier'), field('Active', 'active', 'yesno'), field('Owner', 'owner')]
    const stored = { DocumentType: 'Contract', start_date: '2026-01-01T00:00:00', SUPPLIER: 'Northwind Logistics Inc.', active: true, owner: null, FileName: 'x.docx' }
    expect(itemFieldValues(fields, stored)).toEqual({
      'Document Type': 'Contract',
      'Start date': '2026-01-01',
      Supplier: 'Northwind Logistics Inc.',
      Active: 'true',
    })
  })


  it('names who saved last only when EZOFIS stores a name, never an id', () => {
    expect(lastSavedBy({ modified_by_name: 'Priya Shah', created_by: 'Sam' })).toBe('Priya Shah')
    expect(lastSavedBy({ ModifiedBy: '11111111-2222-3333-4444-555555555555', CreatedBy: 'Sam Lee' })).toBe('Sam Lee')
    expect(lastSavedBy({})).toBe('')
  })

  it('labels the choice with the next version number', () => {
    expect(saveAsLabel('version', 2)).toBe('New version (v3) of existing file')
    expect(saveAsLabel('version', 0)).toBe('New version (v1) of existing file')
    expect(saveAsLabel('separate', 2)).toBe('Separate new document')
  })
})
