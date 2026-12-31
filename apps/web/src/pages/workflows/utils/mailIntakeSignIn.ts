import connectorApi from '@/api/connector'
import {
  cancelSignInTab,
  type ConnectorOAuthResult,
  openSignInTab,
  prepareSignInTab,
  sendSignInTab,
  watchSignInTabResults,
} from '@/lib/connectorOAuthReturn'
import {
  EMAIL_INTAKE_RETURN,
  MAIL_INTAKE_DONE_EVENT,
  type MailIntakePending,
  saveMailIntakeDone,
} from '@/lib/mailIntakeReturn'
import useWorkflowStore from '@/pages/workflows/stores/useWorkflowStore'

/** The browser did not let the sign-in window open. */
export const SIGN_IN_BLOCKED = 'sign-in-blocked'

const SIGN_IN_WINDOW = 'popup,width=560,height=720'

let stopWatching: (() => void) | null = null

/** Leaves the outcome where the mailbox screens read it, and tells them it is there. */
const finish = (pending: MailIntakePending, result: ConnectorOAuthResult) => {
  if (result.succeeded && result.connectorId)
    saveMailIntakeDone({
      ...pending,
      connectorId: result.connectorId,
      linking: true,
      succeeded: false,
    })
  else
    saveMailIntakeDone({
      ...pending,
      error: result.error || 'The sign-in was cancelled or failed.',
      succeeded: false,
    })
  window.dispatchEvent(new Event(MAIL_INTAKE_DONE_EVENT))
}

/**
 * Opens the Google or Microsoft sign-in for a new Email intake mailbox in its own window, so this page and its
 * unsaved changes stay as they are. /auth in that window hands the result back; the mailbox is then linked to the
 * workflow here. Call straight from the click, or the browser blocks the window. Returns an error when the sign-in
 * could not start.
 */
export async function startMailIntakeSignIn(
  provider: 'gmail' | 'outlook',
  workflowId: string,
  /** The signed-in user's own mailbox, from the request page. */
  forSelf = false,
): Promise<null | string> {
  const tab = openSignInTab(SIGN_IN_WINDOW)
  if (!tab) return SIGN_IN_BLOCKED
  const signIn = prepareSignInTab(EMAIL_INTAKE_RETURN)
  const nodeId = useWorkflowStore.getState().selectedNode?.id

  const isOutlook = provider === 'outlook'
  const response = await connectorApi.authorizeOAuth({
    name: `Email Intake ${isOutlook ? 'Outlook' : 'Gmail'}`,
    providerCode: isOutlook ? 'OUTLOOK' : 'GMAIL',
    // MailOwl's own Gmail / Outlook app (catalog.EmailIntakeProviders), apart from other features.
    purpose: forSelf ? 'UserMailbox' : 'EmailIntake',
    successRedirectUrl: signIn.successRedirectUrl,
  })
  if (response.error || !response.payload) {
    cancelSignInTab(tab, signIn.id)
    return response.error || 'sign-in-failed'
  }
  if (!sendSignInTab(tab, response.payload)) {
    cancelSignInTab(tab, signIn.id)
    return SIGN_IN_BLOCKED
  }

  const pending = { at: Date.now(), nodeId, provider, workflowId }
  // Only the latest sign-in is waited for.
  stopWatching?.()
  stopWatching = watchSignInTabResults(EMAIL_INTAKE_RETURN, (result) => {
    stopWatching?.()
    stopWatching = null
    finish(pending, result)
  })
  return null
}
