import { describe, expect, it } from 'vitest'
import { pickSingleFilterValue, serializeFilterValues } from './filterUtils'

describe('pickSingleFilterValue', () => {
  it('takes the newly ticked value over the one already set', () => {
    expect(pickSingleFilterValue(['24h', '1h'], '24h')).toBe('1h')
    expect(pickSingleFilterValue(['1h', '24h'], '24h')).toBe('1h')
    expect(
      pickSingleFilterValue(serializeFilterValues(['app', 'sandbox']), 'app'),
    ).toBe('sandbox')
  })

  it('keeps a single value and clears an empty one', () => {
    expect(pickSingleFilterValue('7d', '24h')).toBe('7d')
    expect(pickSingleFilterValue('24h', '24h')).toBe('24h')
    expect(pickSingleFilterValue('', '24h')).toBe('')
    expect(pickSingleFilterValue(null, '24h')).toBe('')
  })
})
