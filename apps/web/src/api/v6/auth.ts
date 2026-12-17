import authUserStore from '../../stores/authUserStore'
import {
  getFromLocalStorage,
  setToLocalStorage,
} from '../../utils/local-storage'
import { axiosV6 } from '../axios'
import { getSocialProofFor } from './socialProof'

export const getV6ApiErrorMessage = (
  data: unknown,
  fallback: string,
): string => {
  if (!data) return fallback
  if (typeof data === 'string') return data
  if (typeof data === 'object' && data !== null) {
    const record = data as Record<string, unknown>
    if (typeof record.error === 'string') return record.error
    if (typeof record.message === 'string') return record.message
    if (typeof record.title === 'string') return record.title
  }
  return fallback
}

/** One successful /userSession per page load (sign-in or browser refresh). */
let hasFetchedUserSession = false
let inFlightUserSession: Promise<{ data: any; error: string }> | null = null

const USER_SESSION_REDIRECT_FLAG = 'ezofis.userSessionFetched'

/** Clear the once-per-pageload gate (call on logout). */
export const resetUserSessionFetchGate = () => {
  hasFetchedUserSession = false
  inFlightUserSession = null
  try {
    globalThis.sessionStorage?.removeItem(USER_SESSION_REDIRECT_FLAG)
  } catch {
    // ignore
  }
}

/**
 * Keep the "already fetched" gate across a hard redirect after sign-in
 * so AppLayout does not call /userSession again on the next page load.
 */
export const markUserSessionFetchedForRedirect = () => {
  hasFetchedUserSession = true
  try {
    globalThis.sessionStorage?.setItem(USER_SESSION_REDIRECT_FLAG, '1')
  } catch {
    // ignore
  }
}

// The JSON structure required by V6 Signup
export interface V6SignupPayload {
  name: string
  appVersion?: string
  databaseName?: string | null
  email?: string
  firstName?: string
  lastName?: string
  licenseType?: number
  loginType?: string
  organizationName?: string
  password?: string
  platform?: string
  signupSource?: string
  /** Activate workspace with Sandbox activation on: sign-in opens the sandbox until the App is opened. */
  startInSandbox?: boolean
  tenantId?: string | null
}

const signUp = async (payload: V6SignupPayload) => {
  const response: any = {
    data: '',
    error: '',
    tenantId: '',
  }

  try {
    const { data, status } = await axiosV6({
      data: JSON.stringify(payload),
      method: 'POST',
      url: `/Signup`,
    })

    if (status !== 201 && status !== 200) {
      throw new Error('invalid status code')
    }

    if (data) {
      // The sign-up response is not a login (it has no token) and also carries the tenant database's connection
      // string, so none of it is stored. Only the new tenant's id is kept: the login that follows uses it to sign in
      // to this tenant directly, without looking up the email's tenants.
      response.tenantId = String(data.tenantId ?? data.TenantId ?? '')
      response.data = 'Success'
    } else {
      response.error = 'No data returned'
    }
  } catch (e: any) {
    console.error(e)
    response.error = getV6ApiErrorMessage(e?.response?.data, 'error in sign up')
  }

  return response
}

export const sendMailOTP = async (payload: {
  email: string
  requiredOTP?: boolean
}) => {
  const response: any = { data: '', error: '' }
  try {
    const { data, status } = await axiosV6({
      data: JSON.stringify(payload),
      method: 'POST',
      url: `/tenant/checkAuthenticate`,
    })
    if (status !== 201 && status !== 200 && status !== 400)
      throw new Error('invalid status code')
    if (data === 'OTP sent succeeded' || data === 'success') {
      response.data = 'success'
      response.status = status
    } else {
      response.error = 'error in verify mail'
    }
  } catch (e: any) {
    console.error(e)
    response.error = getV6ApiErrorMessage(
      e?.response?.data,
      'error in verify mail',
    )
    response.status = e?.response?.status
  }
  return response
}

export const verifyMailOTP = async (payload: {
  email: string
  otp: string
}) => {
  const response: any = { data: '', error: '' }
  try {
    const { data, status } = await axiosV6({
      data: JSON.stringify(payload),
      method: 'POST',
      url: `/tenant/validateOTP`,
    })
    if (status !== 201 && status !== 200) throw new Error('invalid status code')
    if (data === 'success') {
      response.data = 'Success'
    } else {
      response.error = 'error in verify mail'
    }
  } catch (e: any) {
    console.error(e)
    response.error = getV6ApiErrorMessage(
      e?.response?.data,
      'error in verify mail',
    )
  }
  return response
}

export const getTenants = async (email: string) => {
  const response: any = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      method: 'GET',
      skipAuthToken: true,
      url: `/auth/tenants?email=${encodeURIComponent(email)}`,
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data
  } catch (e: any) {
    console.error(e)
    response.error = getV6ApiErrorMessage(
      e?.response?.data,
      'error fetching tenants',
    )
  }
  return response
}

export const login = async (
  payload: {
    email: string
    password: string
    /** Token of the share link this guest sign-in comes from. */
    shareToken?: string
    /** Token of the sign-request invite this guest sign-in comes from. */
    signInviteToken?: string
    tenantId: string
  },
  options?: { persistIdentity?: boolean },
) => {
  const response: any = { data: null, error: '' }
  try {
    // Share and sign-request guests (external users) can sign in with a password only from their own link:
    // the API checks the token was sent to this email. Other users send neither.
    const { data, status } = await axiosV6({
      data: JSON.stringify({
        email: payload.email,
        password: payload.password,
        shareToken: payload.shareToken,
        signInviteToken: payload.signInviteToken,
      }),
      headers: {
        'X-Tenant-Id': payload.tenantId,
      },
      method: 'POST',
      skipAuthToken: true,
      url: `/auth/ezofis/login`,
    })

    if (status !== 200) throw new Error('invalid status code')

    // A user invited by a share who has not set a password yet: the API answers with
    // no token, so do not save it as a session.
    if (data && !data.accessToken && !data.tempToken && data.userId) {
      response.error =
        'You have not set a password yet. Use "Forgot password" to create one, or sign in with Google or Microsoft.'
      return response
    }

    const challenge = toTwoFactorChallenge(data, payload.tenantId)
    if (challenge) {
      // Two-factor sign in is on: nothing is signed in until the code is checked (completeTwoFactorLogin).
      response.data = { twoFactor: challenge }
    } else if (data) {
      response.data = storeLoginIdentity(data, payload.tenantId, options)
    } else {
      response.error = 'No data returned'
    }
  } catch (e: any) {
    console.error(e)
    response.error = getV6ApiErrorMessage(
      e?.response?.data,
      'Invalid email or password.',
    )
  }
  return response
}

/** Sign-in paused for a second step: the code from the authenticator app, the email or a text message. */
export type TwoFactorChallenge = {
  expiresInSeconds: number
  message: string
  /** 'setup': an authenticator was chosen but isn't linked yet; scan setupQrCodeUri, then enter the app's code. */
  method: 'authenticator' | 'email' | 'setup' | 'sms'
  /** For a text message: the masked number it went to ("•••• 7876"). */
  sentTo: string
  /** Setup only: the same secret for typing into the app by hand. */
  setupKey: string
  /** Setup only: otpauth URI shown as a QR code. */
  setupQrCodeUri: string
  tempToken: string
  tenantId: string
}

/** The sign-in response when two-factor sign in is on (it carries a tempToken instead of tokens). */
const toTwoFactorChallenge = (
  data: unknown,
  tenantId: string,
): null | TwoFactorChallenge => {
  const d = data as null | Record<string, unknown>
  if (!d?.tempToken) return null
  const method = String(d.method || '').toLowerCase()
  const message = d.message ? String(d.message) : ''
  return {
    expiresInSeconds: Number(d.expiresInSeconds) || 300,
    message,
    method:
      method === 'email otp'
        ? 'email'
        : method === 'mobile otp'
          ? 'sms'
          : method === 'authenticator setup'
            ? 'setup'
            : 'authenticator',
    // EzofisAuthService: "OTP sent to mobile •••• 7876".
    sentTo: message.replace(/^OTP sent to mobile\s*/i, ''),
    setupKey: d.setupKey ? String(d.setupKey) : '',
    setupQrCodeUri: d.setupQrCodeUri ? String(d.setupQrCodeUri) : '',
    tempToken: String(d.tempToken),
    tenantId: String(d.tenantId || tenantId),
  }
}

export const getTwoFactorChallenge = (
  data: unknown,
): null | TwoFactorChallenge =>
  (data as { twoFactor?: TwoFactorChallenge } | null)?.twoFactor ?? null

/** Keeps the signed-in identity (or hands it back when persistIdentity is false), like a normal login. */
const storeLoginIdentity = (
  data: Record<string, unknown>,
  tenantId: string,
  options?: { persistIdentity?: boolean },
) => {
  const identityWithTenant = { ...data, tenantId }
  if (options?.persistIdentity === false) return identityWithTenant
  setToLocalStorage(identityWithTenant, 'identity')
  setToLocalStorage(String(tenantId), 'tenantId', 'STRING')
  authUserStore
    .getState()
    .setIdentity(
      identityWithTenant as Parameters<
        ReturnType<typeof authUserStore.getState>['setIdentity']
      >[0],
    )
  return 'Success'
}

/** POST /auth/2fa/complete: finishes a sign-in paused by two-factor sign in. */
export const completeTwoFactorLogin = async (
  payload: { code: string; tempToken: string; tenantId: string },
  options?: { persistIdentity?: boolean },
): Promise<{ data: unknown; error: string }> => {
  try {
    const { data } = await axiosV6({
      data: { code: payload.code, tempToken: payload.tempToken },
      headers: { 'X-Tenant-Id': payload.tenantId },
      method: 'POST',
      skipAuthToken: true,
      skipCancellation: true,
      url: '/auth/2fa/complete',
    })
    if (!data) return { data: null, error: 'No data returned' }
    return {
      data: storeLoginIdentity(data, payload.tenantId, options),
      error: '',
    }
  } catch (e) {
    return {
      data: null,
      error: getV6ApiErrorMessage(
        (e as { response?: { data?: unknown } })?.response?.data,
        'Invalid code.',
      ),
    }
  }
}

export const getSession = async (options?: { force?: boolean }) => {
  const force = Boolean(options?.force)

  // After sign-in (or a prior call this page load), reuse cached session — no extra API hit.
  if (!force && hasFetchedUserSession) {
    return {
      data: authUserStore.getState().session,
      error: '',
    }
  }

  // Hard redirect after login sets this so the next page load skips a duplicate fetch.
  if (!force) {
    try {
      if (
        globalThis.sessionStorage?.getItem(USER_SESSION_REDIRECT_FLAG) === '1'
      ) {
        globalThis.sessionStorage.removeItem(USER_SESSION_REDIRECT_FLAG)
        hasFetchedUserSession = true
        return {
          data: authUserStore.getState().session,
          error: '',
        }
      }
    } catch {
      // ignore
    }
  }

  // Deduplicate concurrent callers (Strict Mode / sign-in + AppLayout race).
  if (inFlightUserSession) {
    return inFlightUserSession
  }

  inFlightUserSession = (async () => {
    const response: { data: any; error: string } = { data: null, error: '' }
    try {
      const { data, status } = await axiosV6({
        method: 'GET',
        url: `/userSession`,
      })
      if (status !== 200) throw new Error('invalid status code')

      if (data) {
        const store = authUserStore.getState()
        const fallbackTenantId =
          (store.identity as any)?.tenantId ||
          (getFromLocalStorage('tenantId', 'STRING') as string) ||
          ''
        const sessionData = {
          ...data,
          tenantId: data.tenantId || fallbackTenantId || data.TenantId || '',
        }
        setToLocalStorage(sessionData, 'session')
        if (sessionData.tenantId) {
          setToLocalStorage(String(sessionData.tenantId), 'tenantId', 'STRING')
        }
        const { setSession } = authUserStore.getState()
        setSession(sessionData)
        response.data = sessionData
      }
      hasFetchedUserSession = true
    } catch (e: any) {
      console.error(e)
      response.error = getV6ApiErrorMessage(
        e?.response?.data,
        'error fetching session',
      )
    } finally {
      inFlightUserSession = null
    }
    return response
  })()

  return inFlightUserSession
}

/** Always re-fetch /userSession (e.g. after role permission changes). */
export const refreshUserSession = () => getSession({ force: true })

export const socialLogin = async (
  payload: {
    email: string
    provider: string
    tenantId: string
  },
  options?: { persistIdentity?: boolean },
) => {
  const response: any = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      data: JSON.stringify({
        email: payload.email,
        provider: payload.provider,
        ...getSocialProofFor(payload.email, payload.provider),
      }),
      headers: {
        'X-Tenant-Id': payload.tenantId,
      },
      method: 'POST',
      skipAuthToken: true,
      url: `/auth/social/login`,
    })

    if (status !== 200) throw new Error('invalid status code')

    const challenge = toTwoFactorChallenge(data, payload.tenantId)
    if (challenge) {
      response.data = { twoFactor: challenge }
    } else if (data) {
      response.data = storeLoginIdentity(data, payload.tenantId, options)
    } else {
      response.error = 'No data returned'
    }
  } catch (e: any) {
    console.error(e)
    response.error = getV6ApiErrorMessage(
      e?.response?.data,
      'error in social login',
    )
  }
  return response
}

export const getSharePreview = async (shareToken: string) => {
  const response: any = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      method: 'GET',
      url: `/repositories/share/${shareToken}/preview`,
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data
  } catch (e: any) {
    console.error(e)
    response.error = getV6ApiErrorMessage(
      e?.response?.data,
      'error fetching share preview',
    )
  }
  return response
}

export const setSharePassword = async (payload: {
  email: string
  password: string
  shareToken: string
  tenantId?: string
}) => {
  const response: any = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      data: JSON.stringify({
        email: payload.email,
        password: payload.password,
        shareToken: payload.shareToken,
      }),
      headers: payload.tenantId
        ? { 'X-Tenant-Id': payload.tenantId }
        : undefined,
      method: 'POST',
      url: `/auth/share/set-password`,
    })

    if (status !== 200 && status !== 201) throw new Error('invalid status code')

    if (data) {
      setToLocalStorage(data, 'identity')
      const { setIdentity } = authUserStore.getState()
      setIdentity(data)
      response.data = 'Success'
    } else {
      response.error = 'No data returned'
    }
  } catch (e: any) {
    console.error(e)
    response.error = getV6ApiErrorMessage(
      e?.response?.data,
      'Failed to set password',
    )
  }
  return response
}

export const shareSocialLogin = async (payload: {
  email: string
  provider: string
  shareToken: string
  tenantId?: string
}) => {
  const response: any = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      data: JSON.stringify({
        email: payload.email,
        provider: payload.provider,
        shareToken: payload.shareToken,
        ...getSocialProofFor(payload.email, payload.provider),
      }),
      headers: payload.tenantId
        ? { 'X-Tenant-Id': payload.tenantId }
        : undefined,
      method: 'POST',
      url: `/auth/share/social-login`,
    })

    if (status !== 200 && status !== 201) throw new Error('invalid status code')

    if (data) {
      setToLocalStorage(data, 'identity')
      const { setIdentity } = authUserStore.getState()
      setIdentity(data)
      response.data = 'Success'
    } else {
      response.error = 'No data returned'
    }
  } catch (e: any) {
    console.error(e)
    response.error = getV6ApiErrorMessage(
      e?.response?.data,
      'error in social login',
    )
  }
  return response
}

export const emailValidate = async (
  tenantId: number | string,
  payload: any,
) => {
  const response: any = { data: '', error: '' }
  try {
    const { data, status } = await axiosV6({
      data: JSON.stringify(payload),
      method: 'POST',
      url: `/activeDirectory/verifyUser/${tenantId}`,
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data
  } catch (e: any) {
    console.error(e)
    response.error = 'error logging in'
    if (e?.response?.status === 404) {
      response.error = 'user account not found'
    } else {
      response.error = getV6ApiErrorMessage(
        e?.response?.data,
        'error logging in',
      )
    }
  }
  return response
}

export const sendShareOtp = async (payload: {
  email: string
  shareToken: string
  tenantId?: string
}) => {
  const response: { data: { sent: boolean } | null; error: string } = {
    data: null,
    error: '',
  }
  const token = String(payload.shareToken || '').trim()
  const email = String(payload.email || '').trim()
  if (!token) {
    response.error = 'Share token is required'
    return response
  }
  if (!email) {
    response.error = 'Email is required'
    return response
  }

  try {
    const { data, status } = await axiosV6({
      data: JSON.stringify({ email }),
      headers: payload.tenantId
        ? { 'X-Tenant-Id': payload.tenantId }
        : undefined,
      method: 'POST',
      skipAuthToken: true,
      url: `/repositories/share/${encodeURIComponent(token)}/otp`,
    })

    if (status !== 200 && status !== 201) throw new Error('invalid status code')
    response.data = data?.sent !== undefined ? data : { sent: true }
  } catch (e: any) {
    console.error(e)
    response.error = getV6ApiErrorMessage(
      e?.response?.data,
      'Failed to send verification code. Please try again.',
    )
  }
  return response
}

export const verifyShareOtp = async (payload: {
  email: string
  otp: string
  shareToken: string
  tenantId?: string
}) => {
  const response: {
    data: {
      [key: string]: any
      accessToken?: string
      expiresIn?: number
      tokenType?: string
      userId?: string
    } | null
    error: string
  } = {
    data: null,
    error: '',
  }
  const token = String(payload.shareToken || '').trim()
  const email = String(payload.email || '').trim()
  const otp = String(payload.otp || '').trim()
  if (!token) {
    response.error = 'Share token is required'
    return response
  }
  if (!email) {
    response.error = 'Email is required'
    return response
  }
  if (!otp) {
    response.error = 'Verification code is required'
    return response
  }

  try {
    const { data, status } = await axiosV6({
      data: JSON.stringify({ email, otp }),
      headers: payload.tenantId
        ? { 'X-Tenant-Id': payload.tenantId }
        : undefined,
      method: 'POST',
      skipAuthToken: true,
      url: `/repositories/share/${encodeURIComponent(token)}/otp/verify`,
    })

    if (status !== 200 && status !== 201) throw new Error('invalid status code')
    response.data = data
  } catch (e: any) {
    console.error(e)
    response.error = getV6ApiErrorMessage(
      e?.response?.data,
      'Invalid or expired verification code.',
    )
  }
  return response
}

export const authApiV6 = {
  emailValidate,
  login,
  markUserSessionFetchedForRedirect,
  refreshUserSession,
  resetUserSessionFetchGate,
  sendMailOTP,
  sendShareOtp,
  shareSocialLogin,
  signUp,
  socialLogin,
  verifyMailOTP,
  verifyShareOtp,
  getSession,
  getSharePreview,
  getTenants,
  setSharePassword,
}

export default authApiV6
