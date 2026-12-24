import { describe, expect, it } from 'vitest'
import { countSearchKinds } from './searchBreakdown'

describe('countSearchKinds', () => {
  it('counts each kind, calling a ticket a request', () => {
    expect(
      countSearchKinds([
        { type: 'document' },
        { type: 'comment' },
        { type: 'ticket' },
        { entity_type: 'document' },
      ]),
    ).toEqual([
      ['document', 2],
      ['comment', 1],
      ['request', 1],
    ])
  })
})
