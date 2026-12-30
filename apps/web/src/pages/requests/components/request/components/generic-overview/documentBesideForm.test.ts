import { describe, expect, it } from 'vitest'
import { showsDocumentBesideForm } from './documentBesideForm'

describe('showsDocumentBesideForm', () => {
  it('shows the document of a document workflow that still has a form', () => {
    expect(showsDocumentBesideForm('DOCUMENT', 0, true)).toBe(true)
    expect(showsDocumentBesideForm('document_form', 2, false)).toBe(true)
  })

  it('leaves the other screens as they are', () => {
    expect(showsDocumentBesideForm('DOCUMENT', 0, false)).toBe(false)
    expect(showsDocumentBesideForm('DOCUMENT', 1, true)).toBe(false)
    expect(showsDocumentBesideForm('FORM', 0, true)).toBe(false)
  })
})
