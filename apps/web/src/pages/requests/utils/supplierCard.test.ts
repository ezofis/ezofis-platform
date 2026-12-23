import { describe, expect, it } from 'vitest'
import { supplierCardStatus } from './supplierCard'

describe('supplierCardStatus', () => {
  it('shows the agent result when it checked the vendor master', () => {
    expect(
      supplierCardStatus(
        { source: 'vendor_master', status: 'ACTIVE' },
        'not_run',
      ),
    ).toBe('complete')
    expect(
      supplierCardStatus(
        { source: 'vendor_master', status: 'MISMATCH' },
        'not_run',
      ),
    ).toBe('complete')
  })

  it('keeps the Verify button when the agent did not check a vendor master', () => {
    expect(supplierCardStatus({ status: 'ACTIVE' }, 'not_run')).toBe('not_run')
    expect(supplierCardStatus({ source: 'vendor_master' }, 'not_run')).toBe(
      'not_run',
    )
    expect(supplierCardStatus(undefined, 'not_run')).toBe('not_run')
  })

  it('does not change a manual check that is running or done', () => {
    expect(
      supplierCardStatus(
        { source: 'vendor_master', status: 'ACTIVE' },
        'pending',
      ),
    ).toBe('pending')
    expect(supplierCardStatus(undefined, 'complete')).toBe('complete')
  })
})
