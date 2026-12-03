import useSetupStore from '@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'
import useDmsSetupStore from '@/pages/dashboard/workflows/document-repository/stores/useDmsSetupStore'
import { setupModeOf } from './firstSetup'
import useSandboxStore from './useSandboxStore'

/**
 * "Where do you want to start?" (onboarding): Sandbox means the sandbox is created (or opened) on the first page load
 * of the App, the app switches into it, and the chosen setup starts there. These keys carry that over the reloads.
 */
export const START_IN_SANDBOX_KEY = 'ezofis.startInSandbox'
/** Setup to start once the app is in the sandbox: "ap" (Accounts Payable) or "dms" (DMS folder). */
export const PENDING_SETUP_KEY = 'ezofis.pendingSetup'
/** Open the sandbox as soon as Create sandbox finishes (onboarding, or Switch to Sandbox from the profile menu). */
export const AUTO_OPEN_SANDBOX_KEY = 'ezofis.autoOpenSandbox'

export type SetupChoice = 'ap' | 'dms'

const get = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
const set = (key: string, value: null | string) => {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // private mode: the flow just stays in the App
  }
}

export const flag = { get, set }

/** Takes the pending setup (once) when the app is in the sandbox. */
export const takePendingSetup = (): null | SetupChoice => {
  const v = get(PENDING_SETUP_KEY)
  set(PENDING_SETUP_KEY, null)
  return v === 'ap' || v === 'dms' ? v : null
}

/** Starts the Accounts Payable setup wizard or the DMS folder setup in the current workspace (App or Sandbox). */
export const launchSetup = (choice: SetupChoice, goHome: () => void) => {
  const apStore = useSetupStore.getState()
  const dmsStore = useDmsSetupStore.getState()

  if (choice === 'dms') {
    apStore.setIsSetupStarted(false)
    apStore.setRestrictNavigationUntilApSetup(false)
    useSetupStore.setState({ isSetupOpen: false })
    set('restrictNavigationUntilApSetup', null)
    dmsStore.startSetup()
    goHome()
    return
  }

  dmsStore.resetSetup()
  apStore.setisApSetUpCompleted(false)
  apStore.setStep(0)
  apStore.setIsSetupStarted(true)
  // The other pages stay locked until the setup is done, except in an App that has a sandbox (setup optional).
  apStore.setRestrictNavigationUntilApSetup(
    setupModeOf(useSandboxStore.getState().status) !== 'optional',
  )
  useSetupStore.setState({ isSetupOpen: false })
  goHome()
}
