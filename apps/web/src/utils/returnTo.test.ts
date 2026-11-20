// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import {
  isReturnablePath,
  isStaticPagePath,
  rememberReturnTo,
  takeReturnTo,
} from './returnTo'

const requestLink =
  '/requests?workflowId=11111111-2222-4333-8444-555555555555&processId=aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

describe('returnTo', () => {
  beforeEach(() => sessionStorage.clear())

  it('keeps a request link once, for the next sign-in', () => {
    rememberReturnTo(requestLink)
    expect(takeReturnTo()).toBe(requestLink)
    expect(takeReturnTo()).toBeNull()
  })

  it('ignores the home page, auth pages and other sites', () => {
    for (const path of [
      '/',
      '/sign-in',
      '/sign-in?x=1',
      '//evil.example.com',
      'https://evil.example.com',
    ]) {
      expect(isReturnablePath(path)).toBe(false)
      rememberReturnTo(path)
      expect(takeReturnTo()).toBeNull()
    }
    expect(isReturnablePath(requestLink)).toBe(true)
  })

  it('knows the API Playground is a static page outside the app', () => {
    for (const path of [
      '/playground',
      '/playground/',
      '/playground/index.html',
      '/playground/?x=1',
    ]) {
      expect(isStaticPagePath(path)).toBe(true)
    }
    for (const path of [
      '/',
      '/requests',
      '/playgrounds',
      '//evil.example.com/playground/',
      'https://evil.example.com/playground/',
    ]) {
      expect(isStaticPagePath(path)).toBe(false)
    }
  })
})
