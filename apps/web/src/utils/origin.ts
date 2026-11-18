// Origin utility module.

/**
 * Turns a configured address (such as VITE_BASE_URL) into the base the app
 * calls. A path such as "/" or "/api" means "this site": it is resolved against
 * the page's own origin, so one build works on every name the site is served
 * on (nonprod: dev.ezofis.com and ezofis-nonprod-app.azurewebsites.net). A full
 * address (https://...) is used as it is. A trailing slash is dropped.
 */
export const resolveBaseUrl = (configured?: string | null): string => {
  const value = String(configured ?? '').trim()
  const isSitePath = value.startsWith('/') && !value.startsWith('//')
  const origin =
    typeof window === 'undefined' ? '' : window.location?.origin || ''
  const base = isSitePath && origin ? `${origin}${value}` : value
  return base.replace(/\/+$/, '')
}

/** The legacy API base (VITE_BASE_URL), resolved for the current site. */
export const getBaseUrl = (): string =>
  resolveBaseUrl(import.meta.env?.VITE_BASE_URL)
