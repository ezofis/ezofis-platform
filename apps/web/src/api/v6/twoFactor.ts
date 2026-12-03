import { axiosV6 } from '../axios'
import { getV6ApiErrorMessage } from './auth'

/** How the user proves who they are at sign-in (see EzofisAuthService.ResolveMfaMethod). */
export type TwoFactorMethod = 'authenticator' | 'email' | 'sms'

export type TwoFactorSetup = {
  manualEntryKey: string
  qrCodeUri: string
}

export type TwoFactorStatus = {
  enabled: boolean
  method: null | TwoFactorMethod
}

/** GET /Users/{id} names these fields "MFAuthentication" and "MFA Methods" (UserExtendedResponse JSON names). */
type UserMfaFields = {
  'MFA Methods'?: null | string
  'MFAuthentication'?: null | string
}

const errorOf = (e: unknown, fallback: string) =>
  getV6ApiErrorMessage(
    (e as { response?: { data?: unknown } })?.response?.data,
    fallback,
  )

/** GET /Users/{id}: whether two-factor sign in is on for this user, and which method sign-in uses. */
export const getTwoFactorStatus = async (
  userId: string,
): Promise<TwoFactorStatus> => {
  const { data } = await axiosV6({
    method: 'GET',
    skipCancellation: true,
    url: `/Users/${userId}`,
  })
  const user = (data ?? {}) as UserMfaFields
  const enabled = user.MFAuthentication?.trim().toLowerCase() === 'yes'
  if (!enabled) return { enabled: false, method: null }
  const method = user['MFA Methods']?.trim().toLowerCase()
  return {
    enabled: true,
    method:
      method === 'email otp'
        ? 'email'
        : method === 'mobile otp'
          ? 'sms'
          : 'authenticator',
  }
}

/** POST /auth/2fa/setup: a new authenticator secret, kept by the server for a few minutes until enabled. */
export const startTwoFactorSetup = async (): Promise<{
  data: null | TwoFactorSetup
  error: string
}> => {
  try {
    const { data } = await axiosV6({
      method: 'POST',
      skipCancellation: true,
      url: '/auth/2fa/setup',
    })
    return { data: data as TwoFactorSetup, error: '' }
  } catch (e) {
    return { data: null, error: errorOf(e, 'We couldn’t start the setup.') }
  }
}

const sendCode = async (
  action: 'disable' | 'enable',
  code: string,
  fallback: string,
): Promise<{ error: string }> => {
  try {
    await axiosV6({
      data: { code },
      method: 'POST',
      skipCancellation: true,
      url: `/auth/2fa/${action}`,
    })
    return { error: '' }
  } catch (e) {
    return { error: errorOf(e, fallback) }
  }
}

/** POST /auth/2fa/enable: turns two-factor sign in on with a code from the authenticator app. */
export const enableTwoFactor = (code: string) =>
  sendCode('enable', code, 'We couldn’t turn on two-factor sign in.')

/** POST /auth/2fa/disable: turns two-factor sign in off; needs a current code (authenticator app, or emailed for email 2FA). */
export const disableTwoFactor = (code: string) =>
  sendCode('disable', code, 'We couldn’t turn off two-factor sign in.')

/** POST /auth/2fa/email/send-code: emails a 6-digit code, to turn email codes on or to confirm turning them off. */
export const sendTwoFactorEmailCode = async (): Promise<{ error: string }> => {
  try {
    await axiosV6({
      method: 'POST',
      skipCancellation: true,
      url: '/auth/2fa/email/send-code',
    })
    return { error: '' }
  } catch (e) {
    return { error: errorOf(e, 'We couldn’t send the code.') }
  }
}

/** POST /auth/2fa/email/enable: sign-in will ask for a code sent by email. */
export const enableEmailTwoFactor = async (
  code: string,
): Promise<{ error: string }> => {
  try {
    await axiosV6({
      data: { code },
      method: 'POST',
      skipCancellation: true,
      url: '/auth/2fa/email/enable',
    })
    return { error: '' }
  } catch (e) {
    return { error: errorOf(e, 'We couldn’t turn on email codes.') }
  }
}

/** POST /auth/2fa/sms/send-code: texts a 6-digit code to the user's mobile number (same SMS service as SLA alerts). */
export const sendTwoFactorSmsCode = async (): Promise<{
  error: string
  to: string
}> => {
  try {
    const { data } = await axiosV6({
      method: 'POST',
      skipCancellation: true,
      url: '/auth/2fa/sms/send-code',
    })
    return {
      error: '',
      to: String((data as { to?: string })?.to ?? ''),
    }
  } catch (e) {
    return {
      error: errorOf(e, 'We couldn’t send the text message.'),
      to: '',
    }
  }
}

/** POST /auth/2fa/sms/enable: sign-in will ask for a code sent by text message. */
export const enableSmsTwoFactor = async (
  code: string,
): Promise<{ error: string }> => {
  try {
    await axiosV6({
      data: { code },
      method: 'POST',
      skipCancellation: true,
      url: '/auth/2fa/sms/enable',
    })
    return { error: '' }
  } catch (e) {
    return { error: errorOf(e, 'We couldn’t turn on text message codes.') }
  }
}
