import axios from 'axios'
import { getV5ApiBaseUrl, isClassicIdentity } from '@/lib/classic-gateway'

// The first lookup runs for every sign-in, V6 users included, so a slow Classic must not hold them up for long.
// Once someone has chosen a Classic account there is nothing else to fall back to, so wait for it.
const LOOKUP_TIMEOUT_MS = 10_000
const ACCOUNT_TIMEOUT_MS = 30_000

const getClient = (chosenAccount: boolean) =>
  axios.create({
    baseURL: getV5ApiBaseUrl(),
    headers: { 'Content-Type': 'application/json' },
    timeout: chosenAccount ? ACCOUNT_TIMEOUT_MS : LOOKUP_TIMEOUT_MS,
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

/** Classic took the password and waits for a code: 1 email, 2 text message, 3 authenticator app. */
export type ClassicMfaChallenge = {
  /** The address or mobile number the code belongs to. */
  destination: string
  method: 'authenticator' | 'email' | 'setup' | 'sms'
  /** First use of the authenticator app: the otpauth URI to scan. */
  setupQrCodeUri: string
}

export const toClassicMfaChallenge = async (
  data: unknown,
  email: string,
  tenantId?: number | string,
): Promise<{ challenge: ClassicMfaChallenge | null; error: string }> => {
  const record = (data || {}) as {
    mfa?: number
    mfaqruri?: string
    tenantId?: number | string
    value?: string
  }
  const destination = String(record.value || '')

  if (record.mfa === 1 || record.mfa === 2) {
    return {
      challenge: {
        destination: destination || (record.mfa === 1 ? email : ''),
        method: record.mfa === 1 ? 'email' : 'sms',
        setupQrCodeUri: '',
      },
      error: '',
    }
  }

  const challenge: ClassicMfaChallenge = {
    destination: destination || email,
    method: 'authenticator',
    setupQrCodeUri: '',
  }
  // Classic sends mfaqruri once the app is linked. Without it, the app has to be set up now.
  if (record.mfaqruri) return { challenge, error: '' }

  const accountId = tenantId || record.tenantId
  try {
    const { data: setup } = await getClient(true)({
      data: JSON.stringify({ email: challenge.destination }),
      headers: {
        Token: accountId
          ? `tenantId ${accountId}`
          : `email ${challenge.destination}`,
      },
      method: 'POST',
      url: '/authenticate/setupAuthenticator',
    })
    const setupQrCodeUri = String(
      (setup as { qrCodeUri?: string } | null)?.qrCodeUri || '',
    )
    if (setupQrCodeUri) {
      return {
        challenge: { ...challenge, method: 'setup', setupQrCodeUri },
        error: '',
      }
    }
  } catch (e) {
    console.error(e)
  }
  return { challenge: null, error: 'error in setup authenticator' }
}

/** Checks the code and returns the Classic identity. */
export const verifyClassicMfa = async (
  payload: {
    challenge: ClassicMfaChallenge
    code: string
    email: string
    password: string
  },
  tenantId?: number | string,
): Promise<{ data: unknown; error: string }> => {
  const { challenge, code, password } = payload
  const isSms = challenge.method === 'sms'
  // Classic checks the code against the address it sent back, which differs from a typed username.
  const email = isSms ? payload.email : challenge.destination || payload.email

  try {
    const { data } = await getClient(true)({
      data: JSON.stringify({
        email,
        loggedFrom: 'WEB',
        mobile: isSms ? challenge.destination : '',
        otp: code,
        password,
      }),
      headers: {
        Token: tenantId ? `tenantId ${tenantId}` : `email ${email}`,
      },
      method: 'POST',
      url: '/authenticate/validateOTP',
    })
    const identity = decodeBase64Json(data)
    return isClassicIdentity(identity)
      ? { data: identity, error: '' }
      : { data: null, error: 'error logging in' }
  } catch (e) {
    const response = axios.isAxiosError(e) ? e.response : undefined
    return {
      data: null,
      error: asErrorMessage(
        response?.data,
        getFallbackMessage(response?.status),
      ),
    }
  }
}

export const loginClassic = async (
  payload: {
    email: string
    /** Email a code instead of asking for the authenticator app (Classic's name for it). */
    isResetPWD?: boolean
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
    const { data, status } = await getClient(Boolean(tenantId))({
      data: JSON.stringify({
        email: payload.email,
        loggedFrom: payload.loggedFrom || 'WEB',
        password: payload.password,
        ...(payload.isResetPWD ? { isResetPWD: true } : {}),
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
    const { data, status } = await getClient(Boolean(tenantId))({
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
