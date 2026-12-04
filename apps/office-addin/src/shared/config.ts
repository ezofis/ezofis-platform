const apiBaseUrl = (import.meta.env.VITE_V6_BASE_URL as string | undefined)?.trim() || 'https://dev.ezofis.com/api'

// Development builds must never write to production (repo rule: no write calls on cloud.ezofis.com from dev or tests).
if (import.meta.env.DEV && /cloud\.ezofis\.com/i.test(apiBaseUrl)) {
  throw new Error('VITE_V6_BASE_URL points at production. Use https://dev.ezofis.com/api or a local API.')
}

export const config = {
  apiBaseUrl: apiBaseUrl.replace(/\/+$/, ''),
  /** Application (client) ID of the Outlook add-in's Entra app registration. Empty: Microsoft sign-in is off. */
  msalClientId: (import.meta.env.VITE_MSAL_CLIENT_ID as string | undefined)?.trim() ?? '',
  /** Recorded in the user's login history, so sign-ins from Outlook can be told apart. */
  loggedFrom: 'OUTLOOK',
} as const

export function microsoftSignInConfigured(): boolean {
  return /^[0-9a-f-]{36}$/i.test(config.msalClientId) && !/^0{8}-/.test(config.msalClientId)
}
