import {
  createNestablePublicClientApplication,
  type AuthenticationResult,
  type IPublicClientApplication,
} from '@azure/msal-browser'

import { config } from '../config'

// Nested App Authentication: Outlook signs the user in to our Entra app with the account already in Outlook,
// usually without a prompt. Needs the "brk-multihub://<host>" redirect URI on the app registration.
const SCOPES = ['openid', 'profile', 'email', 'User.Read']

let app: Promise<IPublicClientApplication> | null = null

function getApp(): Promise<IPublicClientApplication> {
  app ??= createNestablePublicClientApplication({
    auth: {
      clientId: config.msalClientId,
      // Work and school accounts from any customer tenant.
      authority: 'https://login.microsoftonline.com/organizations',
    },
  })
  return app
}

/** True when this Outlook client supports Nested App Authentication. Older clients fall back to email and password. */
export function nestedAuthSupported(): boolean {
  try {
    return Office.context.requirements.isSetSupported('NestedAppAuth', '1.1')
  } catch {
    return false
  }
}

export interface MicrosoftProof {
  email: string
  idToken: string
}

/**
 * Gets a Microsoft ID token for the person signed in to Office. `interactive: false` never shows anything (Outlook's
 * single sign-on, the normal case); `true` falls back to Microsoft's own consent window when Office asks for it
 * (a user's first time, or after an admin change).
 */
export async function signInWithMicrosoft(loginHint?: string, interactive = true): Promise<MicrosoftProof> {
  const pca = await getApp()
  const request = { scopes: SCOPES, loginHint }
  let result: AuthenticationResult
  try {
    result = await pca.acquireTokenSilent(request)
  } catch (e) {
    if (!interactive) throw e
    result = await pca.acquireTokenPopup(request)
  }
  const email = (result.account?.username ?? loginHint ?? '').trim()
  if (!result.idToken || !email) throw new Error('Microsoft sign-in did not return your account details.')
  return { email, idToken: result.idToken }
}
