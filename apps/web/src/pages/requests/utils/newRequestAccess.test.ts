import { describe, expect, it } from 'vitest'
import { getNewRequestAccess, isStartedFromDocument } from './newRequestAccess'

describe('isStartedFromDocument', () => {
  it('matches only Document Approval, whatever the casing', () => {
    expect(isStartedFromDocument(' Document approval ')).toBe(true)
    expect(isStartedFromDocument('Leave Request')).toBe(false)
    expect(isStartedFromDocument(undefined)).toBe(false)
  })
})

describe('getNewRequestAccess', () => {
  it('offers New on a Gmail or Outlook start, ignoring a stored user list', () => {
    for (const settings of [
      { toolType: 'gmail', users: ['u-1'] },
      { toolType: 'outlook', users: ['u-1'] },
      { initiateBy: ['EMAIL', 'USER'], users: ['u-1'] },
    ]) {
      expect(getNewRequestAccess(settings, 'u-2')).toBe('new')
    }
  })

  it('keeps the user list on a manual start', () => {
    const settings = {
      initiateBy: ['USER'],
      mailInitiate: { connectorId: '', connectorType: '' },
      users: ['U-1'],
    }
    expect(getNewRequestAccess(settings, 'u-1')).toBe('new')
    expect(getNewRequestAccess(settings, 'u-2')).toBe('none')
    expect(getNewRequestAccess(settings, null)).toBe('none')
  })

  it('offers New when a manual start lists nobody', () => {
    expect(getNewRequestAccess({ users: [] }, 'u-2')).toBe('new')
    expect(getNewRequestAccess(undefined, 'u-2')).toBe('new')
  })

  it('sends a portal-only start to the portal', () => {
    expect(getNewRequestAccess({ allowPortalUsers: true }, 'u-1')).toBe(
      'portal',
    )
  })
})
