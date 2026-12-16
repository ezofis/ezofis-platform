const apiBaseUrl = (import.meta.env.VITE_V6_BASE_URL as string | undefined)?.trim() || 'https://dev.ezofis.com/api'

// Development builds must never write to production (repo rule: no write calls on cloud.ezofis.com from dev or tests).
if (import.meta.env.DEV && /cloud\.ezofis\.com/i.test(apiBaseUrl)) {
  throw new Error('VITE_V6_BASE_URL points at production. Use https://dev.ezofis.com/api or a local API.')
}

const cleanApi = apiBaseUrl.replace(/\/+$/, '')

/**
 * The EZOFIS web app, for "Open in EZOFIS". Defaults to the API's address without /api (dev.ezofis.com). A hosted
 * build uses VITE_V6_BASE_URL=/api (same site as the task pane), so the web app is this page's own origin.
 */
const webBaseUrl =
  (import.meta.env.VITE_WEB_BASE_URL as string | undefined)?.trim().replace(/\/+$/, '') ||
  (cleanApi.startsWith('/')
    ? window.location.origin
    : /^https?:\/\/localhost:5000/i.test(cleanApi)
      ? 'http://localhost:3000'
      : cleanApi.replace(/\/api$/i, ''))

export const config = {
  apiBaseUrl: cleanApi,
  webBaseUrl,
  /** Host name shown as the workspace on the sign-in and account screens, e.g. dev.ezofis.com. */
  workspace: webBaseUrl.replace(/^https?:\/\//i, ''),
  /** Application (client) ID of the add-in's Entra app registration. Empty: Microsoft sign-in is off. */
  msalClientId: (import.meta.env.VITE_MSAL_CLIENT_ID_PLUGIN as string | undefined)?.trim() ?? '',
} as const

/**
 * The one name of the client-id setting everywhere: `.env.local` on a developer's PC, the GitHub repository variable
 * the non-prod and production image builds read, and the Docker build argument. Keep it the same in all of them.
 */
export const MSAL_CLIENT_ID_SETTING = 'VITE_MSAL_CLIENT_ID_PLUGIN'

/** What to log when the build has no client id: how to fix it where this build runs (a PC, or a hosted build). */
export function missingClientIdAdvice(): string {
  return import.meta.env.DEV
    ? `Set ${MSAL_CLIENT_ID_SETTING} in .env.local and restart npm run dev.`
    : `This hosted build was made without ${MSAL_CLIENT_ID_SETTING}. The EZOFIS administrator must set the repository variable ${MSAL_CLIENT_ID_SETTING} and rebuild and redeploy the web image.`
}

export function microsoftSignInConfigured(): boolean {
  return /^[0-9a-f-]{36}$/i.test(config.msalClientId) && !/^0{8}-/.test(config.msalClientId)
}
