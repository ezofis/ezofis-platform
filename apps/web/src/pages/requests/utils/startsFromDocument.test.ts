import { describe, expect, it } from 'vitest'
import { startsFromDocument } from './workflow.utils'

const withType = (type: string) => ({
  settings: { general: { initiateUsing: { type } } },
})

describe('startsFromDocument', () => {
  it('is true only for a document-only start', () => {
    expect(startsFromDocument(withType('DOCUMENT'))).toBe(true)
    expect(startsFromDocument(withType('DOCUMENT_FORM'))).toBe(false)
    expect(startsFromDocument(withType('FORM'))).toBe(false)
    expect(startsFromDocument(null)).toBe(false)
  })

  it('reads the type from the saved JSON text', () => {
    const workflowJson = JSON.stringify(withType('Document'))
    expect(startsFromDocument({ workflowJson })).toBe(true)
  })
})
