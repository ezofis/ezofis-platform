import { describe, expect, it } from 'vitest'
import { tableLinkName } from './agentDataTables'

describe('tableLinkName', () => {
  it('makes a short, unique name the agent can use', () => {
    expect(tableLinkName('Price List 2026', [])).toBe('price_list_2026')
    expect(tableLinkName('2026 rates', [])).toBe('rates')
    expect(tableLinkName('Price list', ['price_list'])).toBe('price_list_2')
    expect(tableLinkName('أسعار', [])).toBe('table')
  })
})
