// Remembers the in-app page a signed-out user tried to open (for example the
// "Open EZOFIS" button in an SLA email, which links to one request), so that
// sign-in can send them back to it. Kept in sessionStorage as well as in the
// ?redirect= query, because Google / Microsoft sign-in can leave the page.

const KEY = 'ezofis:returnTo'

/** Same-app path worth returning to: not the home page, the auth pages or another site. */
export const isReturnablePath = (value?: string | null): value is string => {
  const path = String(value || '').trim()
  if (!path.startsWith('/') || path.startsWith('//')) return false
  const pathname = path.split(/[?#]/)[0]
  return pathname !== '/' && !/^\/(sign-in|login|sign-up)(\/|$)/i.test(pathname)
}

export const rememberReturnTo = (path?: string | null) => {
  if (!isReturnablePath(path)) return
  try {
    sessionStorage.setItem(KEY, path)
  } catch {
    // Storage blocked (private mode): the ?redirect= query still carries it.
  }
}

/** Reads and clears the remembered page, so it is used once only. */
export const takeReturnTo = (): string | null => {
  try {
    const value = sessionStorage.getItem(KEY)
    sessionStorage.removeItem(KEY)
    return isReturnablePath(value) ? value : null
  } catch {
    return null
  }
}

/**
 * Same-site pages that are not part of the app (served as static files by nginx, e.g. the API Playground at
 * /playground/). Returning to them needs a full page load, not an in-app navigation.
 */
export const isStaticPagePath = (value?: string | null): value is string =>
  isReturnablePath(value) &&
  /^\/playground(\/|$|[?#])/i.test(String(value).trim())
