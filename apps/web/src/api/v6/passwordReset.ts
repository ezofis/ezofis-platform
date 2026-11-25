import { axiosV6 } from '../axios'
import { getV6ApiErrorMessage } from './auth'

/** Why a reset failed, when the server says so (see PasswordResetController). */
export type ResetFailure = 'session_expired' | 'weak_password' | undefined

/** An organisation where the email has a password account. */
export interface ResetOrganisation {
  name: string
  tenantId: string
}

export interface VerifiedResetCode {
  organisations: ResetOrganisation[]
  resetToken: string
}

interface ApiFailure {
  error: string
  failure?: ResetFailure
}

const failureFrom = (e: unknown, fallback: string): ApiFailure => {
  const data = (e as { response?: { data?: unknown } })?.response?.data
  const code =
    typeof data === 'object' && data !== null
      ? (data as { code?: unknown }).code
      : undefined
  return {
    error: getV6ApiErrorMessage(data, fallback),
    failure:
      code === 'session_expired' || code === 'weak_password' ? code : undefined,
  }
}

const post = (url: string, body: Record<string, unknown>) =>
  axiosV6({
    data: body,
    method: 'POST',
    skipAuthToken: true,
    skipCancellation: true,
    url,
  })

/**
 * Asks the server to email a 6-digit code. The server answers the same way for every address, so a success
 * does not mean the email has an account.
 */
export const requestPasswordResetCode = async (
  email: string,
): Promise<{ error: string }> => {
  try {
    await post('/auth/forgot-password', { email })
    return { error: '' }
  } catch (e) {
    return { error: failureFrom(e, 'We couldn’t send the code.').error }
  }
}

/** Checks the emailed code. On success returns the one-time reset token and the organisations to choose from. */
export const verifyPasswordResetCode = async (
  email: string,
  code: string,
): Promise<{ data: null | VerifiedResetCode; error: string }> => {
  try {
    const { data } = await post('/auth/forgot-password/verify', { code, email })
    return { data: data as VerifiedResetCode, error: '' }
  } catch (e) {
    return {
      data: null,
      error: failureFrom(e, 'We couldn’t check the code.').error,
    }
  }
}

/** Sets the new password in the chosen organisation. The reset token works once. */
export const resetPassword = async (payload: {
  email: string
  newPassword: string
  resetToken: string
  tenantId: string
}): Promise<{ error: string; failure?: ResetFailure }> => {
  try {
    await post('/auth/forgot-password/reset', payload)
    return { error: '' }
  } catch (e) {
    return failureFrom(e, 'We couldn’t change the password.')
  }
}
