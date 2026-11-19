// @vitest-environment jsdom
import type { CaptureResult } from 'posthog-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isChunkLoadError } from './chunk-reload'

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

// The module remembers "a reload is pending", so every test gets a fresh copy.
describe('reload guard', () => {
  const reload = vi.fn()
  const missing = new TypeError(
    'Failed to fetch dynamically imported module: https://x.test/assets/a-1.js',
  )
  let mod: typeof import('./chunk-reload')

  beforeEach(async () => {
    vi.resetModules()
    mod = await import('./chunk-reload')
    window.sessionStorage.clear()
    reload.mockClear()
    vi.stubGlobal('location', { ...window.location, reload })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('reloads the first time and marks the reload as pending', () => {
    expect(mod.isChunkReloadPending()).toBe(false)
    expect(mod.reloadOnceForChunkError(1_000_000)).toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(mod.isChunkReloadPending()).toBe(true)
  })

  it('does not start a second reload while one is pending, and still answers "yes, handled"', () => {
    mod.reloadOnceForChunkError(1_000_000)
    expect(mod.reloadOnceForChunkError(1_001_000)).toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does not reload again straight after a reload that did not help (no loop)', () => {
    window.sessionStorage.setItem('chunk-reload-at', '1000000')
    expect(mod.reloadOnceForChunkError(1_010_000)).toBe(false)
    expect(reload).not.toHaveBeenCalled()
    expect(mod.isChunkReloadPending()).toBe(false)
  })

  it('reloads again once the window has passed', () => {
    window.sessionStorage.setItem('chunk-reload-at', '1000000')
    expect(mod.reloadOnceForChunkError(1_031_000)).toBe(true)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('does not reload when session storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    expect(mod.reloadOnceForChunkError()).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })

  it('expects a reload for a missing page file only, and not right after a failed reload', () => {
    expect(mod.isChunkReloadExpected(missing)).toBe(true)
    expect(mod.isChunkReloadExpected(new TypeError('x is undefined'))).toBe(
      false,
    )
    window.sessionStorage.setItem('chunk-reload-at', String(Date.now()))
    expect(mod.isChunkReloadExpected(missing)).toBe(false) // second failure: show the normal error
  })

  it('expects a reload while one is pending, even though the guard is set', () => {
    mod.reloadOnceForChunkError()
    expect(mod.isChunkReloadExpected(missing)).toBe(true)
  })

  it('lets the preload error carry on to the router (never cancels it)', () => {
    mod.installChunkReloadHandler()
    const event = new Event('vite:preloadError', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(mod.isChunkReloadPending()).toBe(true)
  })

  it('stops PostHog reporting the missing-file error only while the reload is pending', async () => {
    const { sanitizeEvent } = await import('./error-sanitizer')
    const exception = () =>
      ({
        event: '$exception',
        properties: {
          $current_url: 'https://x.test/folders',
          $exception_list: [{ type: 'TypeError', value: missing.message }],
        },
        uuid: 'u',
      }) as unknown as CaptureResult
    expect(sanitizeEvent(exception())).not.toBeNull()
    mod.reloadOnceForChunkError()
    expect(sanitizeEvent(exception())).toBeNull()
  })
})
