import { describe, expect, it } from 'vitest'
import { isActivityUserEmail } from './portalWorkflowAccess'

describe('isActivityUserEmail', () => {
  it('matches the person the request was handed to', () => {
    const raw = { activityUserEmail: 'Backup@example.com' }
    expect(isActivityUserEmail(raw, 'backup@example.com')).toBe(true)
    expect(
      isActivityUserEmail(
        { activityUserEmail: 'Backup <backup@example.com>' },
        'backup@example.com',
      ),
    ).toBe(true)
  })

  it('does not match anyone else or a missing email', () => {
    const raw = { activityUserEmail: 'backup@example.com' }
    expect(isActivityUserEmail(raw, 'other@example.com')).toBe(false)
    expect(isActivityUserEmail({}, '')).toBe(false)
    expect(isActivityUserEmail(undefined, 'backup@example.com')).toBe(false)
  })
})
