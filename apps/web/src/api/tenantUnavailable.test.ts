import { describe, expect, it } from 'vitest'
import { isTenantUnavailable } from './tenantUnavailable'

describe('isTenantUnavailable', () => {
  it('matches the deleted-workspace answer', () => {
    expect(isTenantUnavailable(404, { code: 'TENANT_UNAVAILABLE' })).toBe(true)
  })

  it('ignores other 404s and other statuses', () => {
    expect(isTenantUnavailable(404, { error: 'Not found' })).toBe(false)
    expect(isTenantUnavailable(404, '')).toBe(false)
    expect(isTenantUnavailable(500, { code: 'TENANT_UNAVAILABLE' })).toBe(false)
  })
})
