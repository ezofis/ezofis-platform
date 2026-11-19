// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isChunkLoadError, reloadOnceForChunkError } from './chunk-reload'

describe('isChunkLoadError', () => {
  it('recognises the browser messages for a missing page file', () => {
    for (const m of [
      'Failed to fetch dynamically imported module: https://x.test/assets/a-1.js',
      'error loading dynamically imported module',
      'Importing a module script failed.',
      'Unable to preload CSS for /assets/a.css',
      'Loading chunk 42 failed.',
    ]) {
      expect(isChunkLoadError(new TypeError(m))).toBe(true)
    }
    expect(
      isChunkLoadError('Failed to fetch dynamically imported module'),
    ).toBe(true)
  })

  it('ignores every other error', () => {
    expect(isChunkLoadError(new TypeError('x is undefined'))).toBe(false)
    expect(isChunkLoadError(new Error('Failed to fetch'))).toBe(false)
    expect(isChunkLoadError(undefined)).toBe(false)
    expect(isChunkLoadError({ message: 'Loading chunk 1 failed' })).toBe(false)
  })
})

describe('reloadOnceForChunkError', () => {
  const reload = vi.fn()

  beforeEach(() => {
    window.sessionStorage.clear()
    reload.mockClear()
    vi.stubGlobal('location', { ...window.location, reload })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('reloads the first time', () => {
    expect(reloadOnceForChunkError(1_000_000)).toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does not reload again straight after (no reload loop)', () => {
    reloadOnceForChunkError(1_000_000)
    expect(reloadOnceForChunkError(1_010_000)).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('reloads again once the window has passed', () => {
    reloadOnceForChunkError(1_000_000)
    expect(reloadOnceForChunkError(1_031_000)).toBe(true)
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('does not reload when session storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(reloadOnceForChunkError()).toBe(false)
    expect(reload).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })
})
