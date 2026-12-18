import { describe, expect, it } from 'vitest'

import { appTenantName, sandboxTenantName } from './tenantNames'

describe('sandbox tenant names', () => {
  it('adds -SB once', () => {
    expect(sandboxTenantName('ezofis')).toBe('ezofis-SB')
    expect(sandboxTenantName('ezofis-SB')).toBe('ezofis-SB')
    expect(sandboxTenantName(' ezofis ')).toBe('ezofis-SB')
  })

  it('removes -SB for the App name', () => {
    expect(appTenantName('ezofis-SB')).toBe('ezofis')
    expect(appTenantName('ezofis-sb')).toBe('ezofis')
    expect(appTenantName('ezofis')).toBe('ezofis')
  })

  it('handles empty names', () => {
    expect(appTenantName(undefined)).toBe('')
    expect(sandboxTenantName('')).toBe('')
  })
})
