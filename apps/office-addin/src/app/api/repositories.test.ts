import { folderToValues, valuesToFolderPath, type BrowseStructure } from './repositories'

const structure: BrowseStructure = {
  folderFields: [
    { level: 1, name: 'Supplier', sqlColumnName: 'Supplier' },
    { level: 2, name: 'Document Type', sqlColumnName: 'DocumentType' },
  ],
  pathId: 'by-supplier',
  order: ['Supplier', 'documenttype'],
}

describe('folder tree ↔ form values', () => {
  it('turns a chosen folder into folder-field values, top first', () => {
    expect(folderToValues(structure, ['Velotics Inc.', 'Invoice'])).toEqual({ Supplier: 'Velotics Inc.', 'Document Type': 'Invoice' })
    expect(folderToValues(structure, ['Velotics Inc.'])).toEqual({ Supplier: 'Velotics Inc.' })
  })

  it('reads the folder path back from the form, stopping at the first empty level', () => {
    expect(valuesToFolderPath(structure, { Supplier: 'Velotics Inc.', 'Document Type': 'Invoice' })).toEqual(['Velotics Inc.', 'Invoice'])
    expect(valuesToFolderPath(structure, { Supplier: '', 'Document Type': 'Invoice' })).toEqual([])
  })
})
