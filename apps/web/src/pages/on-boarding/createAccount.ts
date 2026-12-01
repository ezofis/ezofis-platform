import { apiRouter } from '@/api/apiRouter'
import { savePendingSignup } from '@/api/v6/pendingSignup'
import useSetupStore from '@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'
import authUserStore from '@/stores/authUserStore'
import onBoardingStore from './stores/onBoardingStore'

let created = false

/**
 * Personalize done: saves the answers and that sign-up should resume at `step` (Activate), so signing out and in
 * again opens Activate. Never blocks the flow.
 */
export const saveOnboardingProgress = async (step: number) => {
  const data = authUserStore.getState().signUpUserData
  if (!data.email || authUserStore.getState().isAuthenticated) return
  const loginType = String(data.loginType || 'EZOFIS').toUpperCase()
  const isSocial = loginType === 'GOOGLE' || loginType === 'MICROSOFT'
  try {
    await savePendingSignup({
      answers: onBoardingStore.getState().answers,
      email: String(data.email),
      firstName: String(data.firstName ?? '').trim(),
      lastName: String(data.lastName ?? '').trim(),
      loginType,
      organisation: String(data.organisation ?? '').trim(),
      password: isSocial ? '' : String(data.password ?? ''),
      step,
    })
  } catch (e: unknown) {
    console.error(e)
  }
}

/**
 * Creates the workspace (the App database, on the 7-day trial) from the details typed on the Complete setup page and
 * signs in to it. It runs at "Activate workspace", so Back can still change every detail until then. With
 * `startInSandbox` the caller creates the sandbox next, and sign-in opens the sandbox until the App is opened.
 * Returns an error text, or '' when the account exists (a second call after a success does nothing, so a retry later
 * in the last step never signs up twice).
 */
export const createAccount = async (
  isWhiteLabel: boolean,
  startInSandbox = false,
): Promise<string> => {
  if (created && authUserStore.getState().isAuthenticated) return ''

  const data = authUserStore.getState().signUpUserData
  const email = data.email
  if (!email) {
    return "We couldn't find your email address. Please start the sign-up process again."
  }
  const loginType = String(data.loginType || 'EZOFIS').toUpperCase()
  const isSocial = loginType === 'GOOGLE' || loginType === 'MICROSOFT'
  const password = isSocial ? '' : data.password

  const contact = isWhiteLabel ? 'Contact support.' : 'Contact the EZOFIS team.'
  const failed = `We couldn't finish setting up your account. ${contact}`

  try {
    const {
      data: result,
      status,
      tenantId,
    } = await apiRouter.signUp({
      email,
      firstName: String(data.firstName ?? '').trim(),
      lastName: String(data.lastName ?? '').trim(),
      licenseType: 3,
      loginType,
      organisation: String(data.organisation ?? '').trim(),
      password,
      startInSandbox,
    })

    if (!(status === 200 || status === 201 || result === 'Success')) {
      return failed
    }
    // Sign in to the tenant that was just created. The email may also belong to other tenants, so the login must
    // not look the tenants up and pick one.
    if (!tenantId) {
      return "Your account was created, but we couldn't find its workspace. Sign in to continue."
    }

    const loginRes = isSocial
      ? await apiRouter.socialLogin(
          { email, loggedFrom: 'WEB', loginType },
          tenantId,
        )
      : await apiRouter.login({ email, password }, tenantId)
    if (loginRes.error) return loginRes.error

    // Fetch the session details to populate the picture and name.
    await apiRouter.userSession()

    const {
      setisApSetUpCompleted,
      setIsSetupStarted,
      setRestrictNavigationUntilApSetup,
    } = useSetupStore.getState()
    setRestrictNavigationUntilApSetup(true)
    setisApSetUpCompleted(false)
    setIsSetupStarted(true)

    // No "success" toast here: the "Your workspace is active" screen is still loading (sandbox, setup), so a success
    // message in the middle made it read as loading, done, loading again.
    created = true
    return ''
  } catch (err: unknown) {
    console.error(err)
    return failed
  }
}
