import axios, { AxiosError, type AxiosInstance } from 'axios'

import { config } from '../config'
import { clearSession, loadSession, type Session } from '../auth/session'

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

export function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error
  if (error instanceof AxiosError) {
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
    if (serverMessage) return new ApiError(serverMessage, status)
    if (status === null) return new ApiError('EZOFIS could not be reached. Check your connection and try again.', null)
    if (status === 401) return new ApiError('Your EZOFIS sign-in has expired. Please sign in again.', status)
    if (status === 403) return new ApiError("You don't have access to this in EZOFIS.", status)
    return new ApiError('Something went wrong in EZOFIS. Please try again.', status)
  }
  return new ApiError('Something went wrong. Please try again.', null)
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
      return Promise.reject(toApiError(error))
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
