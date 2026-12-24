import { describe, expect, it } from 'vitest'
import { getSearchHitTitle } from './globalSearchApi'

const id = '0cc0830b-a60b-4241-9fb7-e2cc3d954394'

describe('getSearchHitTitle', () => {
  it('shows the request number instead of a raw id', () => {
    expect(
      getSearchHitTitle({
        id: {},
        name: 'AI Agent: MATCHED (0.93). Invoice from a supplier',
        requestNo: 'INV-2026-3101',
        title: id,
        type: 'request',
      }),
    ).toBe('INV-2026-3101')
  })

  it('falls back to Untitled when there is only an id', () => {
    expect(getSearchHitTitle({ id: {}, title: id, type: 'request' })).toBe(
      'Untitled',
    )
  })
})
