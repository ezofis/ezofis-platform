import axios, { AxiosError, type AxiosInstance } from 'axios'

import { config } from '../config'
import { clearSession, loadSession, type Session } from '../auth/session'
import { logIssue } from '../log'

/** An API failure with the message the V6 API sent (`{ "error": "…" }`), safe to show to the user. */
export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null,
  ) {
    super(message)
    this.name = 'ApiError'
  }
}

/**
 * What the user reads for an EZOFIS server reply. The server's own text is kept when it is a plain sentence meant for
 * people; known replies are reworded so they say what to do, and technical text (stack traces, SQL, .NET exceptions)
 * is never shown: the console has it (log.ts).
 */
export function friendlyMessage(serverMessage: string | null, status: number | null): string {
  const m = (serverMessage ?? '').trim()
  if (/login with password|use (your )?password/i.test(m)) {
    return "Your EZOFIS account is set to sign in with a password, so it can't sign in with your Microsoft account. Ask your EZOFIS administrator to switch your login type to Microsoft."
  }
  if (/(invalid|expired)\s+(jwt|token)|token\s+(is\s+)?(invalid|expired)|jwt/i.test(m)) return 'Your EZOFIS sign-in has expired. EZOFIS will sign you in again; if it doesn\'t, close the pane and open it again.'
  if (/user\s+(not\s+found|does\s*n[o']t\s+exist)|no\s+user\s+found|not\s+a\s+member/i.test(m)) return "There's no EZOFIS user for your account in this organisation. Ask your EZOFIS administrator to invite you."
  if (/(account|user)\s+(is\s+)?(inactive|disabled|locked|blocked|deactivated)/i.test(m)) return 'Your EZOFIS account is disabled or locked. Ask your EZOFIS administrator.'
  if (/(credit|quota|usage\s+limit|limit\s+exceeded)/i.test(m)) return 'EZOFIS AI has reached its usage limit for your organisation. Ask your EZOFIS administrator, or fill in the fields yourself.'
  // Technical text is for the console, not for people.
  const technical = /exception|stack ?trace|object reference|null reference|npgsql|\bsql\b|syntax error|\bat [a-z]\w+\.|\{.*:.*\}|^\s*</i.test(m) || /^[A-Z_]{4,}$/.test(m)
  if (m && !technical && m.length <= 200) return m
  if (status === null) return "EZOFIS couldn't be reached. Check your internet connection, then try again."
  if (status === 401) return 'Your EZOFIS sign-in has expired. EZOFIS will sign you in again; if it doesn\'t, close the pane and open it again.'
  if (status === 403) return "You don't have permission for this in EZOFIS. Ask your EZOFIS administrator if you need it."
  if (status === 404) return "EZOFIS couldn't find it. It may have been moved or deleted."
  if (status === 408 || status === 504) return 'EZOFIS took too long to answer. Please try again.'
  if (status === 413) return 'The file is too large for EZOFIS.'
  if (status === 429) return 'EZOFIS is busy right now. Wait a moment, then try again.'
  if (status >= 500) return `EZOFIS had a problem on its side (error ${status}). Please try again in a moment; if it keeps happening, tell your EZOFIS administrator.`
  return `EZOFIS couldn't do this (error ${status}). Please try again.`
}

export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error
  if (error instanceof AxiosError) {
    // A request that ran out of time has no status: say so rather than "couldn't be reached".
    if (error.code === 'ECONNABORTED' || error.code === 'ETIMEDOUT') return new ApiError('EZOFIS took too long to answer. Please try again.', 408)
    const status = error.response?.status ?? null
    const data = error.response?.data as { error?: unknown; message?: unknown } | string | undefined
    // Most routes answer { error: "<message>" }; /api/files answers { error: "<code>", message: "<message>" }.
    const serverMessage =
      typeof data === 'object' && data
        ? typeof data.message === 'string' && data.message
          ? data.message
          : typeof data.error === 'string' && data.error
            ? data.error
            : null
        : null
    return new ApiError(friendlyMessage(serverMessage, status), status)
  }
  return new ApiError('Something went wrong. Please try again.', null)
}

/** The server's own words for a failed call, for the console only. */
function serverText(error: unknown): string | null {
  if (!(error instanceof AxiosError)) return null
  const data = error.response?.data as { error?: unknown; message?: unknown } | string | undefined
  if (typeof data === 'string') return data
  if (data && typeof data === 'object') return String(data.message ?? data.error ?? '') || null
  return null
}

interface ClientOptions {
  baseURL?: string
  getSession?: () => Session | null
  /** Called when the API answers 401 to a signed-in call: the session is no longer valid. */
  onUnauthorized?: () => void
}

/**
 * Axios client for the V6 API. Signed-in calls carry `Authorization: Bearer` and `X-Tenant-Id`; every API call is
 * scoped to one organisation. A call can set its own `X-Tenant-Id` (sign-in, before a session exists).
 */
export function createApiClient(options: ClientOptions = {}): AxiosInstance {
  const getSession = options.getSession ?? (() => loadSession())
  const client = axios.create({ baseURL: options.baseURL ?? config.apiBaseUrl, timeout: 60_000 })

  client.interceptors.request.use((request) => {
    const session = getSession()
    if (session) {
      if (!request.headers.has('Authorization')) request.headers.set('Authorization', `Bearer ${session.accessToken}`)
      if (!request.headers.has('X-Tenant-Id')) request.headers.set('X-Tenant-Id', session.tenantId)
    }
    return request
  })

  client.interceptors.response.use(
    (response) => response,
    (error: unknown) => {
      if (error instanceof AxiosError && error.response?.status === 401 && getSession()) {
        options.onUnauthorized?.()
      }
      const shown = toApiError(error)
      const request = error instanceof AxiosError ? error.config : undefined
      logIssue('API', `${(request?.method ?? 'call').toUpperCase()} ${(request?.url ?? '').split('?')[0]} failed`, {
        status: shown.status,
        server: serverText(error),
        shown: shown.message,
        code: error instanceof AxiosError ? error.code : undefined,
      })
      return Promise.reject(shown)
    },
  )

  return client
}

type Listener = () => void
const unauthorizedListeners = new Set<Listener>()

/** Subscribe to "the session ended" (a 401 on a signed-in call). Returns the unsubscribe function. */
export function onSessionEnded(listener: Listener): () => void {
  unauthorizedListeners.add(listener)
  return () => unauthorizedListeners.delete(listener)
}

export const api = createApiClient({
  onUnauthorized: () => {
    clearSession()
    unauthorizedListeners.forEach((listener) => listener())
  },
})
