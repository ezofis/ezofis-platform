import { useEffect } from 'react'
import connectorApi, { type OAuthProviderCode } from '@/api/connector'
import {
  type ConnectorOAuthResult,
  rememberConnectorOAuthReturn,
  takeConnectorOAuthResult,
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
 * sign-in, so it could never report back (the AP step stayed on "Connect"). Same flow as the folder wizard:
 * /auth stores the result and returns here, the wizard state comes back from sessionStorage, and the step
 * picks the result up with useApOAuthResult. Returns only on error; on success the page is leaving.
 */
export const openApOAuthAuthorize = async (
  providerValue: string,
  section: ApOAuthSection,
) => {
  const providerCode = getApOAuthProviderCode(providerValue)
  if (!providerCode) {
    return { error: `Unsupported OAuth provider: ${providerValue}` }
  }

  const response = await connectorApi.authorizeOAuth({
    name: `AP ${providerCode}`,
    providerCode,
    successRedirectUrl: `${window.location.origin}/auth`,
  })

  if (response.error || !response.payload) {
    return { error: response.error || 'Failed to start OAuth' }
  }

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

/** Back from a sign-in started by this step: calls onResult once with the outcome. */
export const useApOAuthResult = (
  section: ApOAuthSection,
  onResult: (result: ConnectorOAuthResult) => void,
) => {
  // Runs once on mount: the result is removed when taken, so a second run finds nothing.
  useEffect(() => {
    const result = takeConnectorOAuthResult(section)
    if (!result) return
    // The wizard is back where it was; a later reload starts the setup normally.
    clearApSetupSnapshot()
    onResult(result)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [section])
}
