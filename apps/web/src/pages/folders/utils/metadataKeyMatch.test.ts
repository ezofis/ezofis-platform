import { describe, expect, it } from 'vitest'
import { metadataKeysMatch, normalizeMetadataKey } from './metadataKeyMatch'

describe('metadataKeysMatch', () => {
  it('matches a key with a field name that has punctuation', () => {
    expect(metadataKeysMatch('ReferenceNo', 'Reference No.')).toBe(true)
    expect(metadataKeysMatch('Reference No.', 'ReferenceNo')).toBe(true)
  })

  it('ignores case, spaces, dashes and underscores', () => {
    expect(metadataKeysMatch('RegisteredID', 'Registered ID')).toBe(true)
    expect(metadataKeysMatch('document_date', 'Document-Date')).toBe(true)
  })

  it('does not match different fields', () => {
    expect(metadataKeysMatch('DocumentCode', 'Document Type')).toBe(false)
    expect(metadataKeysMatch('ReferenceNo', 'Reference No 2')).toBe(false)
  })

  it('keeps non-English letters, so such names still tell fields apart', () => {
    expect(normalizeMetadataKey('رقم المرجع')).not.toBe('')
    expect(metadataKeysMatch('رقم المرجع', 'رقم الوثيقة')).toBe(false)
    expect(metadataKeysMatch('رقم المرجع', 'رقم  المرجع.')).toBe(true)
  })

  it('never matches empty or punctuation-only keys', () => {
    expect(metadataKeysMatch('', '')).toBe(false)
    expect(metadataKeysMatch('...', '--')).toBe(false)
    expect(metadataKeysMatch(undefined, null)).toBe(false)
  })
})
