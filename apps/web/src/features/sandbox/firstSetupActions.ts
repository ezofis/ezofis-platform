import apiRouter from '@/api/apiRouter'
import showToast from '@/components/base/toast/showToast'
import useSetupGuideStore from '@/features/setup-guide/useSetupGuideStore'
import { createDocumentApprovalFormAndWorkflow } from '@/pages/dashboard/workflows/document-approval/createDocumentApproval'
import useDmsSetupStore from '@/pages/dashboard/workflows/document-repository/stores/useDmsSetupStore'
import authUserStore from '@/stores/authUserStore'
import { isAdminRole } from '@/utils/sessionPermissions'
import {
  canOfferApSetup,
  CONFIGURATION_POSTPONED_MESSAGE,
  isSetupPending,
  setupModeOf,
} from './firstSetup'
import { launchSetup, type SetupChoice } from './startInSandbox'
import useSandboxStore from './useSandboxStore'

/** Saves "put off for later" (configuration 2) while the setup is still pending. Returns an error text, or ''. */
export const postponeFirstSetup = async (): Promise<string> => {
  const session = authUserStore.getState().session
  if (!session?.id || !isSetupPending(session.configuration)) return ''
  const res = await apiRouter.saveUserConfiguration(session.id, {
    message: CONFIGURATION_POSTPONED_MESSAGE,
  })
  if (res.error) return String(res.error)
  const latest = authUserStore.getState().session
  if (latest)
    authUserStore.getState().setSession({ ...latest, configuration: 2 })
  return ''
}

/**
 * "Do it later" / "Finish setup later": puts the setup off and makes sure Document Approval exists, also when the setup
 * was already put off (opening the setup saves that). "Set up now" must not create it: the setup does, when it finishes.
 */
export const skipFirstSetup = async (): Promise<string> => {
  const error = await postponeFirstSetup()
  if (!error) await ensureDocumentApproval()
  return error
}

/**
 * Folders starts approvals from a document, so the Document Approval process exists even when the setup is skipped.
 * It is not created twice.
 * A failure is shown but does not undo the postponement.
 */
const ensureDocumentApproval = async () => {
  if (!isAdminRole(authUserStore.getState().session?.role)) return
  try {
    const { error } = await createDocumentApprovalFormAndWorkflow()
    if (error) showToast({ message: error, variant: 'error' })
  } catch (err) {
    console.error('Could not create the Document Approval process:', err)
  }
}

/** Where "Do it later" lands: the page to create the first workflow or folder, not an empty dashboard. */
export const laterLandingPath = (choice: SetupChoice) =>
  choice === 'dms' ? '/folders' : '/workflows'

/** Starts the AP or DMS setup from the App; where the setup is optional, the first-setup popup never comes back. */
export const startFirstSetup = async (
  choice: SetupChoice,
  navigate: (options: { replace?: boolean; to: string }) => unknown,
) => {
  if (setupModeOf(useSandboxStore.getState().status) === 'optional')
    await postponeFirstSetup()
  launchSetup(choice, () => void navigate({ replace: true, to: '/' }))
}

/** "Set up Accounts Payable" entries: App, admin, setup put off (or pending where it is optional). */
export const useApSetupOffer = () => {
  const environment = useSandboxStore((s) => s.status?.environment)
  const mode = useSandboxStore((s) => setupModeOf(s.status))
  const configuration = authUserStore((s) => s.session?.configuration)
  const role = authUserStore((s) => s.session?.role)
  return canOfferApSetup({ configuration, environment, mode, role })
}

/** "Set up DMS" entry in Folders: App or Sandbox, admin, the DMS setup not done or started. */
export const useDmsSetupOffer = () => {
  const environment = useSandboxStore((s) => s.status?.environment)
  const session = authUserStore((s) => s.session)
  const guideOwner = useSetupGuideStore((s) => s.owner)
  const dmsStepDone = useSetupGuideStore((s) => s.done.includes('dms'))
  const dmsStarted = useDmsSetupStore((s) => s.isSetupStarted)
  const dmsCompleted = useDmsSetupStore((s) => s.isSetupCompleted)
  return (
    Boolean(environment) &&
    isAdminRole(session?.role) &&
    Boolean(session) &&
    guideOwner === `${session?.tenantId}:${session?.id}` &&
    !dmsStepDone &&
    !dmsStarted &&
    !dmsCompleted
  )
}
