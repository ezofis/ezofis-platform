import { describe, expect, it } from 'vitest'
import { isAdminRole, isDefaultRole } from './sessionPermissions'

describe('isAdminRole', () => {
  it('is true for the one admin role, Admin', () => {
    expect(isAdminRole('Admin')).toBe(true)
    expect(isAdminRole('admin')).toBe(true)
  })

  it('counts the old owner role names as Admin (sessions signed in before the merge)', () => {
    expect(isAdminRole('TenantAdmin')).toBe(true)
    expect(isAdminRole('Tenant Admin')).toBe(true)
    expect(isAdminRole('Administrator')).toBe(true)
  })

  it('is false for everyone else', () => {
    expect(isAdminRole('TenantUser')).toBe(false)
    expect(isAdminRole('ExternalUser')).toBe(false)
    expect(isAdminRole('Lawyers')).toBe(false)
    expect(isAdminRole('')).toBe(false)
    expect(isAdminRole(undefined)).toBe(false)
    expect(isAdminRole(null)).toBe(false)
  })
})

describe('default roles', () => {
  it('are only Admin and Business User', () => {
    expect(isDefaultRole('Admin')).toBe(true)
    expect(isDefaultRole('Business User')).toBe(true)
    expect(isDefaultRole('TenantUser')).toBe(true)
    expect(isDefaultRole('ExternalUser')).toBe(false)
    expect(isDefaultRole('Estimator')).toBe(false)
  })
})
