import connectorApi from '@/api/connector'

/** Microsoft errors that mean the work account needs its IT admin to approve EZOFIS once. */
export const needsOutlookAdminApproval = (error: string) =>
  /AADSTS(65001|65004|90094|90095)|consent|admin approval/i.test(error)

/**
 * Builds the Microsoft admin consent link for our Outlook email intake app. The app id differs per
 * environment (catalog.EmailIntakeProviders), so it is read from the sign-in URL the API gives us.
 */
export async function getOutlookAdminConsentLink(): Promise<null | string> {
  const response = await connectorApi.authorizeOAuth({
    name: 'Email Intake Outlook',
    providerCode: 'OUTLOOK',
    purpose: 'EmailIntake',
    successRedirectUrl: `${window.location.origin}${window.location.pathname}${window.location.search}`,
  })
  if (response.error || !response.payload) return null
  try {
    const clientId = new URL(response.payload).searchParams.get('client_id')
    if (!clientId) return null
    return `https://login.microsoftonline.com/organizations/adminconsent?client_id=${encodeURIComponent(clientId)}`
  } catch {
    return null
  }
}
