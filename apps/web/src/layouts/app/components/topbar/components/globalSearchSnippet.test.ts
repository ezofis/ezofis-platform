import { describe, expect, it } from 'vitest'
import { readableSnippet } from './globalSearchApi'

describe('readableSnippet', () => {
  it('turns a raw form match into name and value text', () => {
    expect(
      readableSnippet('form_data: {"Invoice No":"INV-1","Due":"10:30"}'),
    ).toBe('Invoice No: INV-1, Due: 10:30')
  })

  it('leaves ordinary text alone', () => {
    expect(readableSnippet('Invoice {draft} "A"')).toBe('Invoice {draft} "A"')
  })
})
