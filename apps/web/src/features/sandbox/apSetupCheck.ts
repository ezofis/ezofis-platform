import { create } from 'zustand'
import apiRouter from '@/api/apiRouter'
import { type ApSetupReason, onboardingApi } from '@/api/v6/onboarding'
import authUserStore from '@/stores/authUserStore'
import { isSetupPending, isSetupPostponed } from './firstSetup'
import { postponeFirstSetup } from './firstSetupActions'

/**
 * Before any Accounts Payable onboarding shows (the first-setup popup, the wizard that opens by itself, the page lock,
 * the dashboard strip), the workspace is checked once per sign-in: AP may already exist, made by another admin, by
 * hand, through MCP or AI Chat, or pushed from the Sandbox.
 * - A workflow with an AP step: the setup counts as done (saved, so it stays settled).
 * - Only a DMS folder: the setup counts as put off (saved); nothing prompts, and "Set up Accounts Payable" stays.
 * - Nothing, or the check fails: onboarding works as before.
 */
interface ApSetupCheckState {
  /** `tenant:user` the answer belongs to. */
  checkedFor: null | string
  configured: boolean
  reason: ApSetupReason | null
  runningFor: null | string
}

const useApSetupCheckStore = create<ApSetupCheckState>(() => ({
  checkedFor: null,
  configured: false,
  reason: null,
  runningFor: null,
}))

const keyOf = (tenantId?: null | string, userId?: null | number | string) =>
  tenantId && userId ? `${tenantId}:${userId}` : null

const needsCheck = (configuration: unknown) =>
  isSetupPending(configuration as string) ||
  isSetupPostponed(configuration as string)

const markDone = async () => {
  const session = authUserStore.getState().session
  if (!session?.id) return
  const res = await apiRouter.saveUserConfiguration(session.id, {
    message: 'configuration:completed',
  })
  if (res.error)
    console.error('Could not save the AP setup as done:', res.error)
  const latest = authUserStore.getState().session
  if (latest)
    authUserStore.getState().setSession({ ...latest, configuration: 1 })
}

/** Checks the current workspace once per tenant and user, while the setup is pending or put off. */
export const runApSetupCheck = async () => {
  const session = authUserStore.getState().session
  const key = keyOf(session?.tenantId, session?.id)
  if (!key || !needsCheck(session?.configuration)) return
  const state = useApSetupCheckStore.getState()
  if (state.checkedFor === key || state.runningFor === key) return
  useApSetupCheckStore.setState({ runningFor: key })

  let configured = false
  let reason: ApSetupReason | null = null
  try {
    const status = await onboardingApi.apStatus()
    configured = status.configured
    reason = status.reason
  } catch (e) {
    console.error('AP setup check failed; onboarding works as before.', e)
  }

  if (configured) {
    if (reason === 'dmsFolder') {
      const error = await postponeFirstSetup()
      if (error) console.error('Could not save the AP setup as put off:', error)
    } else if (needsCheck(authUserStore.getState().session?.configuration)) {
      await markDone()
    }
  }
  useApSetupCheckStore.setState({
    checkedFor: key,
    configured,
    reason,
    runningFor: null,
  })
}

/**
 * Whether AP onboarding may show yet, and whether AP already exists here. `checked` is true once the answer is in,
 * and straight away when there is nothing to check (setup done, or not signed in).
 */
export const useApSetupCheck = () => {
  const session = authUserStore((s) => s.session)
  const key = keyOf(session?.tenantId, session?.id)
  const checkedFor = useApSetupCheckStore((s) => s.checkedFor)
  const configured = useApSetupCheckStore((s) => s.configured)
  const answered = Boolean(key) && checkedFor === key
  return {
    checked: answered || !key || !needsCheck(session?.configuration),
    configured: answered && configured,
  }
}
