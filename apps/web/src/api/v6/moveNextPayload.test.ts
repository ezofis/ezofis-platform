import { describe, expect, it } from 'vitest'

import { apiErrorText, toMoveNextPayload } from './moveNextPayload'

describe('toMoveNextPayload', () => {
  it('leaves out a running number sent as the form entry id', () => {
    expect(toMoveNextPayload({ formEntryId: 1, review: 'SATISFIED' })).toEqual({
      review: 'SATISFIED',
    })
    expect(toMoveNextPayload({ formEntryId: 0 })).toEqual({})
  })

  it('keeps a real id', () => {
    const payload = { formEntryId: '3f2b1c9a-1d2e-4f5a-9b8c-7d6e5f4a3b2c' }

    expect(toMoveNextPayload(payload)).toEqual(payload)
  })
})

describe('apiErrorText', () => {
  it('reads the message out of an error body', () => {
    expect(
      apiErrorText(
        { response: { data: { title: 'Validation failed.' } } },
        'x',
      ),
    ).toBe('Validation failed.')
  })
})
