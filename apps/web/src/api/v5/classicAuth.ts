import axios from 'axios'
import { getV5ApiBaseUrl } from '@/lib/classic-gateway'

// The first lookup runs for every sign-in, V6 users included, so a slow Classic must not hold them up for long.
// Once someone has chosen a Classic account there is nothing else to fall back to, so wait for it.
const LOOKUP_TIMEOUT_MS = 10_000
const ACCOUNT_TIMEOUT_MS = 30_000

const getClient = (tenantId?: number | string) =>
  axios.create({
    baseURL: getV5ApiBaseUrl(),
    headers: { 'Content-Type': 'application/json' },
    timeout: tenantId ? ACCOUNT_TIMEOUT_MS : LOOKUP_TIMEOUT_MS,
  })

const decodeBase64Json = (data: unknown) => {
  if (typeof data !== 'string' || !data) return null
  try {
    const json = atob(data)
    return JSON.parse(json) as unknown
  } catch {
    return null
  }
}

const asErrorMessage = (data: unknown, fallback: string) => {
  // A gateway error page is HTML, not a message for the user.
  if (typeof data === 'string' && data.trim() && !data.trim().startsWith('<'))
    return data.trim()
  if (data && typeof data === 'object') {
    const record = data as Record<string, unknown>
    if (typeof record.error === 'string') return record.error
    if (typeof record.message === 'string') return record.message
  }
  return fallback
}

const getFallbackMessage = (status?: number) => {
  if (status === 404) return 'user account not found'
  if (!status) return 'Unable to reach EZOFIS Classic. Please try again.'
  return 'error logging in'
}

export type ClassicLoginResult = {
  data: unknown
  error: string
  mfa: boolean
  status: number
}

export const loginClassic = async (
  payload: {
    email: string
    loggedFrom?: string
    password: string
    portalId?: string
  },
  tenantId?: number | string,
): Promise<ClassicLoginResult> => {
  const response: ClassicLoginResult = {
    data: null,
    error: '',
    mfa: false,
    status: 0,
  }

  try {
    const { data, status } = await getClient(tenantId)({
      data: JSON.stringify({
        email: payload.email,
        loggedFrom: payload.loggedFrom || 'WEB',
        password: payload.password,
        ...(payload.portalId ? { portalId: payload.portalId } : {}),
      }),
      headers: {
        Token: tenantId ? `tenantId ${tenantId}` : `email ${payload.email}`,
      },
      method: 'POST',
      url: '/authentication/login',
    })

    response.status = status

    if (data && typeof data === 'object' && !Array.isArray(data)) {
      const record = data as { mfa?: number }
      if (record.mfa === 1 || record.mfa === 2 || record.mfa === 3) {
        response.mfa = true
        response.data = data
        return response
      }
    }

    const identity = decodeBase64Json(data)
    if (!identity) {
      response.error = 'error logging in'
      return response
    }

    response.data = identity
  } catch (e) {
    const status = axios.isAxiosError(e) ? e.response?.status : 0
    response.status = status || 0

    if (status === 300 && axios.isAxiosError(e)) {
      response.data = e.response?.data
      return response
    }

    response.error = asErrorMessage(
      axios.isAxiosError(e) ? e.response?.data : undefined,
      getFallbackMessage(status),
    )
  }

  return response
}

export const socialLoginClassic = async (
  payload: { email: string; loggedFrom?: string; loginType: string },
  tenantId?: number | string,
): Promise<ClassicLoginResult> => {
  const response: ClassicLoginResult = {
    data: null,
    error: '',
    mfa: false,
    status: 0,
  }

  try {
    const { data, status } = await getClient(tenantId)({
      data: JSON.stringify({
        email: payload.email,
        loggedFrom: payload.loggedFrom || 'WEB',
        loginType: payload.loginType,
        ...(tenantId ? { tenantId: String(tenantId) } : {}),
      }),
      headers: {
        Token: tenantId ? `tenantId ${tenantId}` : `email ${payload.email}`,
      },
      method: 'POST',
      url: '/authentication/socialLogin',
    })

    response.status = status

    const identity = decodeBase64Json(data)
    if (!identity) {
      response.error = 'error logging in'
      return response
    }

    response.data = identity
  } catch (e) {
    const status = axios.isAxiosError(e) ? e.response?.status : 0
    response.status = status || 0

    if (status === 300 && axios.isAxiosError(e)) {
      response.data = e.response?.data
      return response
    }

    response.error = asErrorMessage(
      axios.isAxiosError(e) ? e.response?.data : undefined,
      getFallbackMessage(status),
    )
  }

  return response
}
