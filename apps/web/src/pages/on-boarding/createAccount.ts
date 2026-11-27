import { apiRouter } from '@/api/apiRouter'
import showToast from '@/components/base/toast/showToast'
import useSetupStore from '@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'
import authUserStore from '@/stores/authUserStore'

let created = false

/**
 * Creates the account from the details typed on the Complete setup page and signs in to it. It runs at the end of
 * onboarding, so Back can still change every detail until then. Returns an error text, or '' when the account exists
 * (a second call after a success does nothing, so a retry later in the last step never signs up twice).
 */
export const createAccount = async (isWhiteLabel: boolean): Promise<string> => {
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

    created = true
    showToast({
      message: 'Account Setup Completed Successfully',
      variant: 'success',
    })
    return ''
  } catch (err: unknown) {
    console.error(err)
    return failed
  }
}
