/**
 * After a deploy, a tab that was opened before it still points at page files (chunks) the new build no longer has.
 * Opening a page then fails with "Failed to fetch dynamically imported module" (a TypeError with no stack). A reload fixes
 * it, so we reload once automatically instead of showing the crash screen and reporting an error to PostHog.
 *
 * The original error must still reach the router: Vite's `vite:preloadError` must NOT be cancelled, because then the
 * failed import resolves to `undefined` and the router throws a different, unrecognisable TypeError.
 */

const RELOAD_KEY = 'chunk-reload-at'
// A second failure inside this window means a reload did not help (real outage, blocked file): show the normal error.
const RELOAD_WINDOW_MS = 30_000

const CHUNK_ERROR =
  /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|unable to preload css|loading (?:css )?chunk [\w-]+ failed/i

// True from the moment this page asks the browser to reload, until the page goes away.
let reloadPending = false

/** Vite fires this event when a preloaded file fails. Start one reload, and let the error carry on to the router. */
export function installChunkReloadHandler() {
  if (typeof window === 'undefined') return
  window.addEventListener('vite:preloadError', () => {
    reloadOnceForChunkError()
  })
}

/** True for the browser errors raised when a code-split file cannot be downloaded. Only the message is read. */
export function isChunkLoadError(error: unknown): boolean {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : ''
  return CHUNK_ERROR.test(message)
}

/** True when this error is a missing page file and a reload is already running or is about to start. */
export function isChunkReloadExpected(error: unknown): boolean {
  return (
    isChunkLoadError(error) && (reloadPending || !reloadedRecently(Date.now()))
  )
}

/** True while this page is reloading itself because of a missing page file. */
export function isChunkReloadPending(): boolean {
  return reloadPending
}

/**
 * Reloads the page once per RELOAD_WINDOW_MS. Returns true when a reload was started, false when it was skipped
 * (already reloaded a moment ago, or session storage is unavailable and a loop could not be ruled out).
 */
export function reloadOnceForChunkError(now: number = Date.now()): boolean {
  if (reloadPending) return true
  if (reloadedRecently(now)) return false
  try {
    window.sessionStorage.setItem(RELOAD_KEY, String(now))
  } catch {
    return false
  }
  reloadPending = true
  window.location.reload()
  return true
}

function reloadedRecently(now: number): boolean {
  try {
    const last = Number(window.sessionStorage.getItem(RELOAD_KEY))
    return Boolean(last) && now - last < RELOAD_WINDOW_MS
  } catch {
    return true // storage unavailable: assume a reload just happened, so there is no loop
  }
}
