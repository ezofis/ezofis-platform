import { describe, expect, it } from 'vitest'
import { fixSuggestedFields } from './fileNameField'

const field = (
  fieldName: string,
  includeInFolderStructure = false,
  dataType = 'SHORT_TEXT',
) => ({ dataType, fieldName, includeInFolderStructure })

const folderNames = (fields: ReturnType<typeof fixSuggestedFields>) =>
  fields.filter((f) => f.includeInFolderStructure).map((f) => f.fieldName)

describe('fixSuggestedFields', () => {
  it('ends the structure on an identifier instead of a status', () => {
    const fields = fixSuggestedFields([
      field('Vendor Name', true),
      field('Payment Status', true, 'SINGLE_SELECT'),
      field('Invoice Number'),
      field('Amount Due'),
    ])

    expect(folderNames(fields)).toEqual([
      'Vendor Name',
      'Payment Status',
      'Invoice Number',
    ])
    expect(fields.every((f) => f.dataType !== 'SINGLE_SELECT')).toBe(true)
  })

  it('leaves a structure that already ends on a name', () => {
    const input = [field('Document Type', true), field('Employee Name', true)]

    expect(folderNames(fixSuggestedFields(input))).toEqual([
      'Document Type',
      'Employee Name',
    ])
  })
})
