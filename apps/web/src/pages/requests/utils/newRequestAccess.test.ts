import { describe, expect, it } from 'vitest'
import {
  canConnectMailbox,
  getNewRequestAccess,
  isStartedFromDocument,
} from './newRequestAccess'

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

  it('limits uploading to the people an Email step names', () => {
    const settings = {
      toolType: 'gmail',
      uploadAccess: 'selected',
      users: ['u-1'],
    }
    expect(getNewRequestAccess(settings, 'u-1')).toBe('new')
    expect(getNewRequestAccess(settings, 'u-2')).toBe('none')
    expect(getNewRequestAccess({ ...settings, users: [] }, 'u-1')).toBe('none')
    expect(
      getNewRequestAccess({ ...settings, uploadAccess: 'all' }, 'u-2'),
    ).toBe('new')
  })

  it('offers New to someone added after "All users" was picked', () => {
    expect(getNewRequestAccess({ allUsers: true, users: [] }, 'u-new')).toBe(
      'new',
    )
  })

  it('offers nothing when an Email step turns uploading off', () => {
    expect(
      getNewRequestAccess({ toolType: 'gmail', uploadAccess: 'none' }, 'u-1'),
    ).toBe('none')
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

describe('canConnectMailbox', () => {
  it('follows the Email step setting', () => {
    const selected = {
      mailboxAccess: 'selected',
      users: ['U-1'],
    }
    expect(canConnectMailbox({ mailboxAccess: 'all' }, 'u-2')).toBe(true)
    expect(canConnectMailbox(selected, 'u-1')).toBe(true)
    expect(canConnectMailbox(selected, 'u-2')).toBe(false)
    expect(canConnectMailbox({ mailboxAccess: 'off' }, 'u-1')).toBe(false)
    expect(canConnectMailbox(undefined, 'u-1')).toBe(false)
  })
})
