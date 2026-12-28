import { describe, expect, it } from 'vitest'
import {
  type DraftSettingsUser,
  mapDraftUserToUpdatePayload,
} from './mapCreateUserPayload'

const user = (loginType: string) =>
  ({
    accountExpiryDate: '2026-01-01',
    email: 'user@example.com',
    firstName: 'Test',
    groups: [],
    lastName: 'User',
    loginType,
    mfaMethods: [],
    passwordExpiryDays: 90,
    username: 'user',
  }) as unknown as DraftSettingsUser

describe('mapDraftUserToUpdatePayload', () => {
  it('does not send the saved expiry date for a single sign-on login', () => {
    expect(
      mapDraftUserToUpdatePayload(user('MS Entra ID')).accountExpiryDate,
    ).toBe('')
  })

  it('sends the expiry date for a password login', () => {
    expect(
      mapDraftUserToUpdatePayload(user('Password')).accountExpiryDate,
    ).toContain('T')
  })
})

describe('mapDraftUserToUpdatePayload password', () => {
  const draft = { ...user('Password'), password: 'Example#12345' }

  it('sends the first password when leaving single sign-on', () => {
    expect(mapDraftUserToUpdatePayload(draft, user('GoogleSSO')).password).toBe(
      'Example#12345',
    )
  })

  it('keeps the password unless a reset is asked for', () => {
    expect(
      mapDraftUserToUpdatePayload(draft, user('Password')).password,
    ).toBeUndefined()
  })
})
