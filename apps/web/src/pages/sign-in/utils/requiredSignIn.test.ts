import { describe, expect, it } from 'vitest'
import { getRequiredSignIn, isSameSignInEmail } from './requiredSignIn'

describe('getRequiredSignIn', () => {
  it.each([
    ['You should login with Microsoft', 'Microsoft'],
    ['You should login with GOOGLE.', 'Google'],
    ['You should sign in with password', 'password'],
    ['Please sign in with Microsoft to continue.', 'Microsoft'],
    ['Invalid password', null],
    ['You should login with Okta', null],
    ['', null],
    [undefined, null],
  ])('reads %s as %s', (message, method) => {
    expect(getRequiredSignIn(message)).toBe(method)
  })
})

describe('isSameSignInEmail', () => {
  it('accepts only the account owner', () => {
    expect(isSameSignInEmail('Bob@example.com', 'bob@example.com')).toBe(true)
    expect(isSameSignInEmail('bob@example.com', 'eve@example.com')).toBe(false)
  })

  it('cannot compare a username', () => {
    expect(isSameSignInEmail('bob', 'bob@example.com')).toBe(true)
  })
})
