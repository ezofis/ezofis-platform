// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { resolveBaseUrl } from './origin'

describe('resolveBaseUrl', () => {
  it('resolves a site path against the page origin', () => {
    const origin = window.location.origin
    expect(resolveBaseUrl('/')).toBe(origin)
    expect(resolveBaseUrl('/api')).toBe(`${origin}/api`)
    expect(resolveBaseUrl(' /api/ ')).toBe(`${origin}/api`)
  })

  it('keeps a full address as it is, without a trailing slash', () => {
    expect(resolveBaseUrl('https://cloud.example.com/api')).toBe(
      'https://cloud.example.com/api',
    )
    expect(resolveBaseUrl('https://app.example.com/')).toBe(
      'https://app.example.com',
    )
  })

  it('does not treat a protocol-relative address as a site path', () => {
    expect(resolveBaseUrl('//other.example.com')).toBe('//other.example.com')
  })

  it('returns an empty string when nothing is configured', () => {
    expect(resolveBaseUrl(undefined)).toBe('')
    expect(resolveBaseUrl('')).toBe('')
  })
})
