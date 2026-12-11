import { describe, expect, it } from 'vitest'
import {
  getClassicRedirectTarget,
  isClassicGatewayHost,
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
    expect(isClassicGatewayHost('ezofis-prod-app.azurewebsites.net')).toBe(true)
    expect(
      isClassicGatewayHost('ezofis-prod-app-staging.azurewebsites.net'),
    ).toBe(true)
    expect(isClassicGatewayHost('APP.ezofis.com')).toBe(true)
  })

  it('rejects other hosts', () => {
    expect(isClassicGatewayHost('ezprodapp.azurewebsites.net')).toBe(false)
    expect(isClassicGatewayHost('cloud.ezofis.com')).toBe(false)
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
})
