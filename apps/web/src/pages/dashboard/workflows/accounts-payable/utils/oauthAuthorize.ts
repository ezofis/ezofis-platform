import { useEffect, useRef } from 'react'
import connectorApi, { type OAuthProviderCode } from '@/api/connector'
import {
  cancelSignInTab,
  type ConnectorOAuthResult,
  openSignInTab,
  prepareSignInTab,
  rememberConnectorOAuthReturn,
  sendSignInTab,
  takeConnectorOAuthResult,
  watchSignInTabResults,
} from '@/lib/connectorOAuthReturn'
import {
  clearApSetupSnapshot,
  saveApSetupSnapshot,
} from '../stores/apSetupOAuthSnapshot'
import setupStore, { type ApSetupSnapshotState } from '../stores/useSetupStore'

const PROVIDER_CODE_BY_VALUE: Record<string, OAuthProviderCode> = {
  'GCP': 'GCP',
  'gmail': 'GMAIL',
  'Google Drive': 'GOOGLE_DRIVE',
  'OneDrive': 'ONEDRIVE',
  'One Drive': 'ONEDRIVE',
  'outlook': 'OUTLOOK',
  'QuickBooks': 'QUICKBOOKS',
  'SAP': 'SAP_XSUAA',
  'sap': 'SAP_XSUAA',
  'SAP-XSUAA': 'SAP_XSUAA',
  'SAP_XSUAA': 'SAP_XSUAA',
  'sap_xsuaa': 'SAP_XSUAA',
}

/** Which AP setup step a sign-in belongs to; /auth hands the result back under this name. */
export type ApOAuthSection = 'AP_EMAIL' | 'AP_ERP'

export const getApOAuthProviderCode = (
  value: string,
): OAuthProviderCode | null => PROVIDER_CODE_BY_VALUE[value] ?? null

/**
 * Sends this tab to the provider's sign-in. A popup loses its link to this page after Microsoft/Google
 * sign-in, so it could never report back (the AP step stayed on "Connect"). Same flow as the folder panel:
 * the sign-in opens in a new tab and /auth there hands the result back to this page (useApOAuthResult).
 * Call it straight from the click (the tab opens before the first await). When the browser blocks the
 * tab, this tab goes to the sign-in instead; the wizard state comes back from sessionStorage.
 */
export const openApOAuthAuthorize = async (
  providerValue: string,
  section: ApOAuthSection,
) => {
  const providerCode = getApOAuthProviderCode(providerValue)
  if (!providerCode) {
    return { error: `Unsupported OAuth provider: ${providerValue}` }
  }

  const tab = openSignInTab()
  const signIn = tab ? prepareSignInTab(section) : null

  // Gmail / Outlook mail signs in with the Email intake app (catalog.EmailIntakeProviders), the same one as the
  // email node's "Add mailbox": Gmail accepts its new-mail watch, so the setup's mailbox reads mail too.
  const isMailbox =
    section === 'AP_EMAIL' &&
    (providerCode === 'GMAIL' || providerCode === 'OUTLOOK')
  const response = await connectorApi.authorizeOAuth({
    name: `AP ${providerCode}`,
    providerCode,
    ...(isMailbox ? { purpose: 'EmailIntake' as const } : {}),
    successRedirectUrl:
      signIn?.successRedirectUrl ?? `${window.location.origin}/auth`,
  })

  if (response.error || !response.payload) {
    if (signIn) cancelSignInTab(tab, signIn.id)
    return { error: response.error || 'Failed to start OAuth' }
  }

  if (signIn && sendSignInTab(tab, response.payload)) return { error: '' }

  // The browser blocked the new tab: sign in in this tab.
  if (signIn) cancelSignInTab(tab, signIn.id)
  saveApSetupForSignIn()
  rememberConnectorOAuthReturn(section)
  window.location.assign(response.payload)
  return { error: '' }
}

/**
 * Saves the wizard right before the tab leaves for a sign-in (also used by the Folders storage panel in
 * the Cloud Storage step), so the store starts from it when this tab comes back.
 */
export const saveApSetupForSignIn = () => {
  const state = setupStore.getState()
  saveApSetupSnapshot<ApSetupSnapshotState>({
    emailSettings: state.emailSettings,
    // Uploaded files cannot be saved; the ERP step asks for them again if it needs them.
    erpSettings: {
      ...state.erpSettings,
      uploadedLineItemTemplate: null,
      uploadedTemplate: null,
    },
    isSetupOpen: state.isSetupOpen,
    isSetupStarted: state.isSetupStarted,
    step: state.step,
    storageSettings: state.storageSettings,
  })
}

/** Calls onResult with the outcome of a sign-in this step started (new tab, or this tab as a fallback). */
export const useApOAuthResult = (
  section: ApOAuthSection,
  onResult: (result: ConnectorOAuthResult) => void,
) => {
  const onResultRef = useRef(onResult)
  useEffect(() => {
    onResultRef.current = onResult
  })

  useEffect(() => {
    // Back from a same-tab sign-in: the result is removed when taken, so a second run finds nothing.
    const result = takeConnectorOAuthResult(section)
    if (result) {
      // The wizard is back where it was; a later reload starts the setup normally.
      clearApSetupSnapshot()
      onResultRef.current(result)
    }
    // A new-tab sign-in reports back while this page stays open.
    return watchSignInTabResults(section, (tabResult) =>
      onResultRef.current(tabResult),
    )
  }, [section])
}
