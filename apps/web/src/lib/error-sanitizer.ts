import type { CaptureResult } from 'posthog-js'
import { isChunkLoadError, isChunkReloadPending } from './chunk-reload'

/**
 * Runs on every PostHog event before it leaves the browser (`before_send`).
 * Rules (docs/devops/ERROR-CAPTURE-PLAN.md): error events keep the exception type and the file and line of each frame, but
 * never the message (it can quote client data). No event keeps a query string or a #fragment in any address.
 */

const URL_KEYS = [
  '$current_url',
  '$referrer',
  '$initial_referrer',
  '$initial_current_url',
  '$session_entry_url',
  '$session_entry_referrer',
  '$exception_source',
]

// Segments that look like record ids: UUIDs and numbers of 3 or more digits.
const ID_SEGMENT =
  /\/(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d{3,})(?=\/|$)/gi

type ExceptionItem = {
  stacktrace?: { frames?: Frame[] }
  value?: unknown
} & Record<string, unknown>

type Frame = Record<string, unknown>

export function sanitizeEvent(
  event: CaptureResult | null,
): CaptureResult | null {
  if (!event) return event
  const props = event.properties as Record<string, unknown>
  if (event.event === '$exception' && isBrowserNoise(props)) return null
  cleanUrls(props)
  cleanUrls(event.$set as Record<string, unknown> | undefined)
  cleanUrls(event.$set_once as Record<string, unknown> | undefined)

  if (event.event === '$exception') {
    const list = props.$exception_list as ExceptionItem[] | undefined
    for (const item of list ?? []) {
      item.value = '' // the message
      for (const frame of item.stacktrace?.frames ?? []) {
        if (typeof frame.filename === 'string') {
          frame.filename = stripQueryAndHash(frame.filename)
        }
      }
    }
    const frame = topFrame(list)
    if (frame) props.error_frame = frame
    // Older event shapes carry the message in these fields.
    delete props.$exception_message
    delete props.$exception_values
    props.error_route = templatePath(
      pathOf(String(props.$current_url ?? props.$pathname ?? '')),
    )
  }
  return event
}

// Messages the browser itself raises and that no one can act on. They carry no client data, so they are only read here
// (before the message is dropped) to decide whether to keep the event. They would otherwise become one `Error` group per
// page that uses a resizing canvas or table (workflow builder, request lists).
const BROWSER_NOISE =
  /^(?:ResizeObserver loop (?:limit exceeded|completed with undelivered notifications\.?)|Script error\.?)$/i

/** True when every exception in the event is a known harmless browser message. */
export function isBrowserNoise(props: Record<string, unknown>): boolean {
  const list = props.$exception_list as ExceptionItem[] | undefined
  const messages = (list ?? []).map((item) => item.value)
  if (messages.length === 0 && typeof props.$exception_message === 'string')
    messages.push(props.$exception_message)
  return (
    messages.length > 0 &&
    messages.every(
      (m) =>
        typeof m === 'string' &&
        (BROWSER_NOISE.test(m.trim()) ||
          // A missing page file while this page is already reloading itself (see chunk-reload.ts): nothing to fix.
          (isChunkReloadPending() && isChunkLoadError(m))),
    )
  )
}

export function stripQueryAndHash(value: string): string {
  const cut = value.search(/[?#]/)
  return cut === -1 ? value : value.slice(0, cut)
}

/** `/requests/12345/edit` becomes `/requests/:id/edit` (a route template, good for grouping and safe to store). */
export function templatePath(path: string): string {
  return stripQueryAndHash(path).replace(ID_SEGMENT, '/:id')
}
/** `file.js:LINE` of the frame that threw (the last one, preferring app code). Used to tell crashes on one page apart. */
export function topFrame(list: ExceptionItem[] | undefined): string | null {
  const frames = (list?.[0]?.stacktrace?.frames ?? []).filter(
    (f) => typeof f.filename === 'string' && f.filename !== '',
  )
  const pick =
    [...frames].reverse().find((f) => f.in_app === true) ??
    frames[frames.length - 1]
  if (!pick) return null
  const file = stripQueryAndHash(String(pick.filename)).split('/').pop() ?? ''
  if (!file) return null
  return typeof pick.lineno === 'number' ? `${file}:${pick.lineno}` : file
}

function cleanUrls(bag: Record<string, unknown> | undefined) {
  if (!bag) return
  for (const key of URL_KEYS) {
    const v = bag[key]
    if (typeof v === 'string') bag[key] = stripQueryAndHash(v)
  }
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname
  } catch {
    return stripQueryAndHash(url)
  }
}
