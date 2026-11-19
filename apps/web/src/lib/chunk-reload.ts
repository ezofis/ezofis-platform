/**
 * After a deploy, a tab that was opened before it still points at page files (chunks) the new build no longer has.
 * Opening a page then fails with "Failed to fetch dynamically imported module" (a TypeError with no stack). A reload fixes
 * it, so we reload once automatically instead of showing the crash screen and reporting an error to PostHog.
 */

const RELOAD_KEY = 'chunk-reload-at'
// A second failure inside this window means a reload did not help (real outage, blocked file): show the normal error.
const RELOAD_WINDOW_MS = 30_000

const CHUNK_ERROR =
  /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|unable to preload css|loading (?:css )?chunk [\w-]+ failed/i

/** Vite fires this event when a preloaded file fails. Reload once; if the guard says no, let the error through. */
export function installChunkReloadHandler() {
  if (typeof window === 'undefined') return
  window.addEventListener('vite:preloadError', (event) => {
    if (reloadOnceForChunkError()) event.preventDefault()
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

/**
 * Reloads the page once per RELOAD_WINDOW_MS. Returns true when a reload was started, false when it was skipped
 * (already reloaded a moment ago, or session storage is unavailable and a loop could not be ruled out).
 */
export function reloadOnceForChunkError(now: number = Date.now()): boolean {
  try {
    const last = Number(window.sessionStorage.getItem(RELOAD_KEY))
    if (last && now - last < RELOAD_WINDOW_MS) return false
    window.sessionStorage.setItem(RELOAD_KEY, String(now))
  } catch {
    return false
  }
  window.location.reload()
  return true
}
