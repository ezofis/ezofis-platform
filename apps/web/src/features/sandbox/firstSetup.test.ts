import { describe, expect, it } from 'vitest'
import { shouldAskFirstSetup } from './firstSetup'

const admin = { locked: false, mode: 'optional' as const, role: 'Admin' }

describe('shouldAskFirstSetup', () => {
  it('asks an admin while the setup is pending', () => {
    expect(shouldAskFirstSetup({ ...admin, configuration: 0 })).toBe(true)
    expect(shouldAskFirstSetup({ ...admin, configuration: '0' })).toBe(true)
  })

  it('does not ask again once Do it later was chosen (put off)', () => {
    expect(shouldAskFirstSetup({ ...admin, configuration: 2 })).toBe(false)
    expect(shouldAskFirstSetup({ ...admin, configuration: '2' })).toBe(false)
  })

  it('does not ask once the setup is done', () => {
    expect(shouldAskFirstSetup({ ...admin, configuration: 1 })).toBe(false)
  })

  it('asks only admins, where the setup is optional and the trial has not ended', () => {
    expect(
      shouldAskFirstSetup({ ...admin, configuration: 0, role: 'TenantUser' }),
    ).toBe(false)
    expect(
      shouldAskFirstSetup({ ...admin, configuration: 0, mode: 'required' }),
    ).toBe(false)
    expect(
      shouldAskFirstSetup({ ...admin, configuration: 0, locked: true }),
    ).toBe(false)
  })
})
