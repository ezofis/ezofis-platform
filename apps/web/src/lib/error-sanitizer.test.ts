/* eslint-disable @typescript-eslint/no-explicit-any -- tests read loosely typed event properties */
import type { CaptureResult } from 'posthog-js'
import { describe, expect, it } from 'vitest'
import {
  sanitizeEvent,
  stripQueryAndHash,
  templatePath,
  topFrame,
} from './error-sanitizer'

const make = (event: string, properties: Record<string, unknown>, extra = {}) =>
  ({ event, properties, uuid: 'u', ...extra }) as unknown as CaptureResult

describe('error sanitizer', () => {
  it('drops the message of an exception and keeps type and file:line', () => {
    const e = make('$exception', {
      $current_url: 'https://x.test/requests/12345/edit?name=Jane#top',
      $exception_list: [
        {
          stacktrace: {
            frames: [
              {
                colno: 5,
                filename: 'https://x.test/assets/a.js?v=1',
                lineno: 10,
              },
            ],
          },
          type: 'TypeError',
          value: 'Cannot read name of Jane Doe, invoice 4711',
        },
      ],
      $exception_message: 'Jane Doe',
      $exception_values: ['Jane Doe'],
    })
    const out = sanitizeEvent(e)!
    const p = out.properties as any
    expect(p.$exception_list[0].value).toBe('')
    expect(p.$exception_list[0].type).toBe('TypeError')
    expect(p.$exception_list[0].stacktrace.frames[0]).toEqual({
      colno: 5,
      filename: 'https://x.test/assets/a.js',
      lineno: 10,
    })
    expect(p.$exception_message).toBeUndefined()
    expect(p.$exception_values).toBeUndefined()
    expect(p.error_route).toBe('/requests/:id/edit')
    expect(JSON.stringify(out)).not.toMatch(/Jane|4711|name=/)
  })

  it('strips query and fragment from addresses on every event', () => {
    const e = make(
      '$pageview',
      {
        $current_url: 'https://x.test/a?token=abc#h',
        $referrer: 'https://y.test/?q=1',
      },
      { $set_once: { $initial_current_url: 'https://x.test/b?x=1' } },
    )
    const out = sanitizeEvent(e)!
    expect((out.properties as any).$current_url).toBe('https://x.test/a')
    expect((out.properties as any).$referrer).toBe('https://y.test/')
    expect((out.$set_once as any).$initial_current_url).toBe('https://x.test/b')
  })

  it('does not drop events and leaves other properties alone', () => {
    expect(sanitizeEvent(null)).toBeNull()
    const e = make('custom', { a: 1 })
    expect(sanitizeEvent(e)).toBe(e)
    expect((e.properties as any).a).toBe(1)
  })

  it('templates ids but not words or short numbers', () => {
    expect(templatePath('/f/3b1f0c52-91d0-4c7a-8e9a-0a1b2c3d4e5f/view')).toBe(
      '/f/:id/view',
    )
    expect(templatePath('/page/2')).toBe('/page/2')
    expect(templatePath('/x/987654')).toBe('/x/:id')
    expect(stripQueryAndHash('/a?b#c')).toBe('/a')
  })
})

describe('error frame', () => {
  const item = (frames: Record<string, unknown>[]) => [
    { stacktrace: { frames }, type: 'TypeError' },
  ]
  it('uses the last app-code frame as file:line, without path or query', () => {
    const list = item([
      {
        filename: 'https://x.test/assets/vendor.js?v=2',
        in_app: false,
        lineno: 9,
      },
      {
        filename: 'https://x.test/assets/Page-ab12.js?v=1',
        in_app: true,
        lineno: 42,
      },
      { filename: 'https://x.test/assets/vendor.js', in_app: false, lineno: 3 },
    ])
    expect(topFrame(list)).toBe('Page-ab12.js:42')
  })
  it('falls back to the last frame, and to nothing when there are none', () => {
    expect(topFrame(item([{ filename: '/a/b.js', lineno: 7 }]))).toBe('b.js:7')
    expect(topFrame(item([]))).toBeNull()
    expect(topFrame(undefined)).toBeNull()
  })
  it('sets error_frame on the event', () => {
    const e = make('$exception', {
      $current_url: 'https://x.test/a',
      $exception_list: item([
        { filename: 'https://x.test/assets/a.js', lineno: 5 },
      ]),
    })
    expect((sanitizeEvent(e)!.properties as any).error_frame).toBe('a.js:5')
  })

  describe('harmless browser messages', () => {
    const exc = (value: string, type = 'Error') =>
      make('$exception', {
        $current_url: 'https://x.test/workflow-builder/new',
        $exception_list: [{ type, value }],
      })

    it('drops ResizeObserver loop and cross-origin "Script error." events', () => {
      for (const m of [
        'ResizeObserver loop completed with undelivered notifications.',
        'ResizeObserver loop limit exceeded',
        'Script error.',
      ]) {
        expect(sanitizeEvent(exc(m))).toBeNull()
      }
    })

    it('keeps real errors, empty messages, and mixed lists', () => {
      expect(
        sanitizeEvent(exc('Cannot read properties of undefined')),
      ).not.toBeNull()
      expect(sanitizeEvent(exc(''))).not.toBeNull()
      const mixed = make('$exception', {
        $current_url: 'https://x.test/a',
        $exception_list: [
          { type: 'Error', value: 'Script error.' },
          { type: 'TypeError', value: 'x is undefined' },
        ],
      })
      expect(sanitizeEvent(mixed)).not.toBeNull()
    })

    it('never drops other event types', () => {
      expect(
        sanitizeEvent(make('$pageview', { $current_url: 'https://x.test/a' })),
      ).not.toBeNull()
    })
  })
})
