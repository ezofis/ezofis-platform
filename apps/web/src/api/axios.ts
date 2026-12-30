import axios, {
  type AxiosError,
  type AxiosResponse,
  type InternalAxiosRequestConfig,
} from 'axios'
import {
  isCreditsExhausted,
  showCreditsExhausted,
} from '../features/credits/creditsExhausted'
import {
  isSandboxLocked,
  showSandboxLocked,
} from '../features/sandbox/sandboxLocked'
import { isAuthEntryPath, reloadToSignIn } from '../lib/branding/session'
import usePortalSessionStore, {
  getActivePortalAccessToken,
  getActivePortalTenantId,
  getPortalIdFromPathname,
} from '../pages/portal/stores/usePortalSessionStore'
import authUserStore from '../stores/authUserStore'
import { getBaseUrl } from '../utils/origin'
import { rememberReturnTo } from '../utils/returnTo'
import { addServerErrorHint } from './serverErrorHint'
import { isTenantUnavailable } from './tenantUnavailable'

// Dynamic Base URL Resolution based on environment and hostname
export const getApiBaseUrl = (): string => {
  if (
    typeof window !== 'undefined' &&
    window.location?.hostname?.includes('cloud.ezofis.com')
  ) {
    return 'https://cloud.ezofis.com/api'
  }
  return (
    getBaseUrl() ||
    process.env.REACT_APP_API_URL ||
    'https://cloud.ezofis.com/api'
  )
}

export const getV6ApiBaseUrl = (): string => {
  if (
    typeof window !== 'undefined' &&
    window.location?.hostname?.includes('cloud.ezofis.com')
  ) {
    return 'https://cloud.ezofis.com/api'
  }
  return import.meta.env?.VITE_V6_BASE_URL || 'https://cloud.ezofis.com/api'
}

const API_URL = getApiBaseUrl()
const V6_API_URL = getV6ApiBaseUrl()

// --- 1. Standard Axios Instance ---
export const _axios = axios.create({
  baseURL: API_URL,
  headers: { 'Content-Type': 'application/json' },
})

// --- 2. V6 Axios Instance ---
export const axiosV6 = axios.create({
  baseURL: V6_API_URL,
  headers: { 'Content-Type': 'application/json' },
})

// Helper type to extend Axios config with metadata for timing and cancellation
declare module 'axios' {
  export interface AxiosRequestConfig {
    metadata?: { startTime: Date }
    skipAuthToken?: boolean
    skipCancellation?: boolean
  }
}

interface CustomConfig extends InternalAxiosRequestConfig {
  metadata?: { startTime: Date }
  skipAuthToken?: boolean
  skipCancellation?: boolean
}

// --- Request Cancellation Logic ---
const pendingRequests = new Map<string, AbortController>()

const generateRequestKey = (config: InternalAxiosRequestConfig) => {
  return [config.method, config.url, JSON.stringify(config.params || {})].join(
    '&',
  )
}

const addPendingRequest = (config: CustomConfig) => {
  if (config.skipCancellation) return
  const requestKey = generateRequestKey(config)

  if (pendingRequests.has(requestKey)) {
    const previousController = pendingRequests.get(requestKey)
    previousController?.abort('Cancelled by new identical request')
  }

  const controller = new AbortController()
  config.signal = controller.signal
  pendingRequests.set(requestKey, controller)
}

const removePendingRequest = (config: CustomConfig) => {
  if (config.skipCancellation) return
  const requestKey = generateRequestKey(config)
  const controller = pendingRequests.get(requestKey)
  // Only clear if this response/error belongs to the controller still tracked
  // for the key (a superseded request must not drop the newer in-flight one).
  if (controller && config.signal === controller.signal) {
    pendingRequests.delete(requestKey)
  }
}

// --- Request Interceptor ---
_axios.interceptors.request.use(
  (config: CustomConfig) => {
    addPendingRequest(config)
    return config
  },
  (error) => Promise.reject(error),
)

// --- V6 Request Interceptor (Auth Token) ---
axiosV6.interceptors.request.use(
  (config: CustomConfig) => {
    if (!config.skipAuthToken) {
      const portalToken = getActivePortalAccessToken()
      const accessToken =
        portalToken || authUserStore.getState()?.identity?.accessToken

      if (accessToken) {
        config.headers.set('Authorization', `Bearer ${accessToken}`)
      }
      const portalTenantId = portalToken ? getActivePortalTenantId() : undefined
      if (portalTenantId) {
        config.headers.set('X-Tenant-Id', portalTenantId)
      }
    }

    addPendingRequest(config)
    return config
  },
  (error) => Promise.reject(error),
)

// --- Shared Response Interceptors for unencrypted instances ---
const handleResponseSuccess = (response: AxiosResponse) => {
  removePendingRequest(response.config as CustomConfig)
  return response
}

const handleResponseError = (error: AxiosError) => {
  if (error.config) {
    removePendingRequest(error.config as CustomConfig)
  }

  if (axios.isCancel(error)) {
    return Promise.reject(error)
  }

  addServerErrorHint(error)

  // Hard block at 0 credits (uploads, workflow starts, AI): one app-wide dialog. The caller still gets the error.
  if (isCreditsExhausted(error.response?.status, error.response?.data)) {
    showCreditsExhausted(error.response?.data)
  }

  // Trial ended (view only): the API refuses every write. No message (in view only nothing the person can click
  // writes); if this page did not know the trial had ended, the trial-ended screen covers it.
  if (isSandboxLocked(error.response?.status, error.response?.data)) {
    showSandboxLocked()
  }

  // A deleted or deactivated workspace can't be used again: end the session like an expired one.
  if (
    error.response?.status === 401 ||
    isTenantUnavailable(error.response?.status, error.response?.data)
  ) {
    const pathname =
      globalThis.window === undefined ? '' : window.location.pathname
    // A shared form's page has no EZOFIS sign-in: leave the one this browser may have alone.
    if (pathname.startsWith('/f/')) return Promise.reject(error)
    const portalId = getPortalIdFromPathname(pathname)
    if (portalId) {
      usePortalSessionStore.getState().clearSession(portalId)
      return Promise.reject(error)
    }

    const store = authUserStore.getState()
    if (
      globalThis.window !== undefined &&
      !isAuthEntryPath(pathname) &&
      !pathname.startsWith('/sign-request')
    ) {
      // Session expired on a deep link (e.g. a request opened from an SLA
      // email): come back to it after signing in again.
      rememberReturnTo(`${pathname}${window.location.search}`)
      reloadToSignIn()
    }
    store.resetAuthState()
  }
  return Promise.reject(error)
}

_axios.interceptors.response.use(handleResponseSuccess, handleResponseError)

axiosV6.interceptors.response.use(handleResponseSuccess, handleResponseError)
