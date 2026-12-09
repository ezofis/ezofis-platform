import { describe, expect, it } from 'vitest'
import { fieldName, normalizeOutputFields } from './agentOutputFields'

describe('output fields', () => {
  it('stores a typed name in the field-name form', () => {
    expect(fieldName(' PO number ')).toBe('po_number')
    expect(fieldName('2nd Contact (email)')).toBe('nd_contact_email')
    expect(fieldName('!!')).toBe('')
  })

  it('reads the section answer', () => {
    const out = normalizeOutputFields({
      etag: 'e1',
      value: {
        fields: [{ locked: null, path: 'rfq.deadline', type: 'string' }],
      },
    })
    expect(out).toEqual({
      etag: 'e1',
      fields: [
        {
          description: '',
          locked: null,
          path: 'rfq.deadline',
          type: 'string',
        },
      ],
    })
  })
})
