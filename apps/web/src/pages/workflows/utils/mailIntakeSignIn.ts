import connectorApi from '@/api/connector'
import { rememberMailIntakePending } from '@/lib/mailIntakeReturn'
import useWorkflowStore from '@/pages/workflows/stores/useWorkflowStore'

/**
 * Sends this tab to the Google or Microsoft sign-in for a new Email intake mailbox. /auth links the mailbox to the
 * workflow and brings the tab straight back here. Returns an error message when the sign-in could not start.
 */
export async function startMailIntakeSignIn(
  provider: 'gmail' | 'outlook',
  workflowId: string,
  /** The signed-in user's own mailbox, from the request page. */
  forSelf = false,
): Promise<null | string> {
  const isOutlook = provider === 'outlook'
  const response = await connectorApi.authorizeOAuth({
    name: `Email Intake ${isOutlook ? 'Outlook' : 'Gmail'}`,
    providerCode: isOutlook ? 'OUTLOOK' : 'GMAIL',
    // MailOwl's own Gmail / Outlook app (catalog.EmailIntakeProviders), apart from other features.
    purpose: forSelf ? 'UserMailbox' : 'EmailIntake',
    // Come straight back to this workflow page (no in-between page); it reads the result from the URL.
    successRedirectUrl: `${window.location.origin}${window.location.pathname}${window.location.search}`,
  })
  if (response.error || !response.payload) {
    return response.error || 'sign-in-failed'
  }
  rememberMailIntakePending(
    workflowId,
    provider,
    useWorkflowStore.getState().selectedNode?.id,
  )
  window.location.assign(response.payload)
  return null
}
