import { describe, expect, it } from 'vitest'
import { isStaffPath } from './staffRoutes'

describe('isStaffPath', () => {
  it('matches the staff console and anything under it', () => {
    expect(isStaffPath('/staff')).toBe(true)
    expect(isStaffPath('/staff/')).toBe(true)
    expect(isStaffPath('/staff/ai-gateway')).toBe(true)
  })

  it('does not match other pages that merely start with the same letters', () => {
    expect(isStaffPath('/')).toBe(false)
    expect(isStaffPath('/staffing')).toBe(false)
    expect(isStaffPath('/settings')).toBe(false)
    expect(isStaffPath('/folders/staff')).toBe(false)
  })
})
