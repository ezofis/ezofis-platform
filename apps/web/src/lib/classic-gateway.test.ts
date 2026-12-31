// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getClassicRedirectTarget,
  isClassicGatewayHost,
  isClassicPortalIdentity,
  persistClassicIdentity,
  persistClassicPortalScope,
  redirectToClassicIfNeeded,
} from './classic-gateway'

const classicIdentity = { iv: 'iv', key: 'key', token: 'token' }
const v6Identity = { accessToken: 'access' }

const at = (pathname: string, search = '', hash = '') => ({
  hash,
  pathname,
  search,
})

describe('isClassicGatewayHost', () => {
  it('accepts the V6 hosts that proxy Classic', () => {
    expect(isClassicGatewayHost('cloud.ezofis.com')).toBe(true)
    expect(isClassicGatewayHost('ezofis-prod-app.azurewebsites.net')).toBe(true)
    expect(
      isClassicGatewayHost('ezofis-prod-app-staging.azurewebsites.net'),
    ).toBe(true)
    expect(isClassicGatewayHost('APP.ezofis.com')).toBe(true)
  })

  it('rejects other hosts', () => {
    expect(isClassicGatewayHost('ezprodapp.azurewebsites.net')).toBe(false)
    expect(isClassicGatewayHost('dev.ezofis.com')).toBe(false)
    expect(isClassicGatewayHost('customer.example.com')).toBe(false)
  })
})

describe('getClassicRedirectTarget', () => {
  it('sends a Classic-only session from the root to Classic', () => {
    expect(getClassicRedirectTarget(at('/'), classicIdentity)).toBe('/v5/')
  })

  it('keeps the path, query and hash of an old Classic link', () => {
    expect(
      getClassicRedirectTarget(
        at('/workflows/inbox', '?id=1', '#top'),
        classicIdentity,
      ),
    ).toBe('/v5/workflows/inbox?id=1#top')
  })

  it('leaves V6 pages alone', () => {
    for (const path of [
      '/sign-in',
      '/portals/t1/p1',
      '/auth',
      '/embed/dashboard',
      '/acme',
    ]) {
      expect(getClassicRedirectTarget(at(path), classicIdentity)).toBeNull()
    }
  })

  it('never redirects a page already under Classic', () => {
    expect(
      getClassicRedirectTarget(at('/v5/workflows'), classicIdentity),
    ).toBeNull()
    expect(getClassicRedirectTarget(at('/v5app/'), classicIdentity)).toBeNull()
  })

  it('does nothing without a Classic-only identity', () => {
    expect(getClassicRedirectTarget(at('/workflows'), null)).toBeNull()
    expect(getClassicRedirectTarget(at('/workflows'), v6Identity)).toBeNull()
    expect(
      getClassicRedirectTarget(at('/workflows'), {
        ...classicIdentity,
        ...v6Identity,
      }),
    ).toBeNull()
  })

  it.each([
    '/form/7/12',
    '/form/entries/7/12/3',
    '/mobileUpload/7/3/abc-1',
    '/mobileupload/7/3/abc-1',
    '/workflows/7/3/12/90',
    '/workflows/history/7/3/12/90',
    '/workflows/preview/7/3/12/90',
    '/workflows/tanker',
    '/workflows/verifier/',
  ])('sends the public Classic page %s to Classic for everyone', (path) => {
    for (const identity of [null, classicIdentity, v6Identity]) {
      expect(getClassicRedirectTarget(at(path, '?a=1', '#b'), identity)).toBe(
        `/v5${path}?a=1#b`,
      )
    }
  })

  it.each([
    '/',
    '/form-builder/12',
    '/forms/12/entries',
    '/workflows',
    '/workflows/inbox/12',
    '/workflows/builder/12',
    '/workflows/7/3/12',
    '/portals/7/1',
    '/portals/6f1c2a9e-4b7d-4c1a-9a53-2f0d8e7b5c41',
    '/acme',
  ])('keeps %s on V6 for V6 and signed-out users', (path) => {
    expect(getClassicRedirectTarget(at(path), null)).toBeNull()
    expect(getClassicRedirectTarget(at(path), v6Identity)).toBeNull()
  })

  it.each([
    ['/repositories/browse', '/sign-in'],
    ['/users/browse', '/sign-in'],
    ['/Account', '/sign-in'],
    ['/portals/browse', '/sign-in'],
    ['/portals/builder/5', '/sign-in'],
    ['/signUp', '/sign-up'],
  ])('sends a signed-out visitor from %s to %s', (path, target) => {
    expect(getClassicRedirectTarget(at(path), null)).toBe(target)
    expect(getClassicRedirectTarget(at(path), v6Identity)).toBeNull()
    expect(getClassicRedirectTarget(at(path), classicIdentity)).toBe(
      `/v5${path}`,
    )
  })

  it('opens the Classic portal builder only for a Classic session', () => {
    expect(
      getClassicRedirectTarget(at('/portals/builder/5'), classicIdentity),
    ).toBe('/v5/portals/builder/5')
    expect(
      getClassicRedirectTarget(at('/portals/7/1'), classicIdentity),
    ).toBeNull()
  })
})

describe('isClassicPortalIdentity', () => {
  beforeEach(() => localStorage.clear())

  it('tells a portal sign-in from a Classic app sign-in', () => {
    persistClassicIdentity(classicIdentity, { portalId: '1', tenantId: '7' })
    expect(isClassicPortalIdentity(classicIdentity)).toBe(true)
    // Classic later saves its own sign-in over the portal one.
    expect(
      isClassicPortalIdentity({ ...classicIdentity, token: 'app-token' }),
    ).toBe(false)

    persistClassicIdentity(classicIdentity)
    expect(isClassicPortalIdentity(classicIdentity)).toBe(false)
  })

  it('counts a portal sign-in saved before the note existed', () => {
    persistClassicPortalScope('7', '1')
    expect(isClassicPortalIdentity(classicIdentity)).toBe(true)
  })

  it('does not send a portal sign-in to Classic from the root', () => {
    persistClassicIdentity(classicIdentity, { portalId: '1', tenantId: '7' })
    const replace = vi.fn()
    vi.stubGlobal('location', { ...at('/'), hostname: 'localhost', replace })

    expect(redirectToClassicIfNeeded()).toBe(false)
    expect(replace).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})
