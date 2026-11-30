import { axiosV6 } from '@/api/axios'
import { getV6ApiErrorMessage } from '@/api/v6/auth'
import { getSocialProofFor } from '@/api/v6/socialProof'

/**
 * "Create account" saves only the typed details (catalog.PendingSignups). The workspace and its databases are created
 * at "Activate workspace". Signing in before that resumes the sign-up at Personalize.
 */
export type PendingSignupDetails = {
  /** Answers given in Personalize (kept when signing in again). */
  answers?: null | Record<string, string | string[]>
  email: string
  firstName: null | string
  lastName: null | string
  loginType: string
  organisation: null | string
  /** Onboarding step to resume at (6 = Activate); null = Personalize. */
  step?: null | number
}

type Result<T> = { data: T | null; error: string; status?: number }

/** Saves the Complete setup details. `saved: false` (table not set up yet) never blocks sign-up. */
export const savePendingSignup = async (payload: {
  /** Personalize done: the step to resume at and the answers so far. */
  answers?: Record<string, string | string[]>
  email: string
  firstName: string
  lastName: string
  loginType: string
  organisation: string
  password: string
  step?: number
}): Promise<Result<{ saved: boolean }>> => {
  try {
    const { data } = await axiosV6({
      data: JSON.stringify(payload),
      method: 'POST',
      skipAuthToken: true,
      skipCancellation: true,
      url: '/Signup/pending',
    })
    return { data: data as { saved: boolean }, error: '' }
  } catch (e: unknown) {
    const response = (e as { response?: { data?: unknown } })?.response
    return {
      data: null,
      error: getV6ApiErrorMessage(
        response?.data,
        "We couldn't save your details. Please try again.",
      ),
    }
  }
}

/**
 * After a sign-in found no workspace: is there a saved sign-up for this person? Password for EZOFIS login, the
 * Google / Microsoft token for social sign-in. `data` is null when there is nothing to resume.
 */
export const resumePendingSignup = async (
  email: string,
  credentials: { password: string } | { provider: string },
): Promise<Result<PendingSignupDetails>> => {
  const body =
    'password' in credentials
      ? { email, password: credentials.password }
      : {
          email,
          provider: credentials.provider,
          ...getSocialProofFor(email, credentials.provider),
        }
  try {
    const { data } = await axiosV6({
      data: JSON.stringify(body),
      method: 'POST',
      skipAuthToken: true,
      skipCancellation: true,
      url: '/Signup/pending/resume',
    })
    return { data: data as PendingSignupDetails, error: '' }
  } catch (e: unknown) {
    const response = (e as { response?: { data?: unknown; status?: number } })
      ?.response
    return {
      data: null,
      error: getV6ApiErrorMessage(response?.data, ''),
      status: response?.status,
    }
  }
}
