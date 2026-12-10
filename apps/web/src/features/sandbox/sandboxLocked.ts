/**
 * sessionStorage key: the trial-ended screen was shown in this tab since sign-in. It shows once per sign-in; after that
 * the app stays view only without it (also after a reload). Cleared on sign-out.
 */
export const TRIAL_CARD_SHOWN_KEY = 'ezofis-trial-card-shown'

/** Code the API sends with 423 when a write hits a workspace whose trial has ended (view only). */
export const SANDBOX_LOCKED_CODE = 'SANDBOX_LOCKED'

/** True for an API error body `{ code: 'SANDBOX_LOCKED' }` with status 423. */
export const isSandboxLocked = (status?: number, data?: unknown) =>
  status === 423 &&
  typeof data === 'object' &&
  data !== null &&
  (data as { code?: unknown }).code === SANDBOX_LOCKED_CODE

let handling = false

/**
 * Called by the axios interceptors when a call was refused because the trial ended. Shows nothing: in view only every
 * create and change is already disabled, so a refused call is never something the person did. If this page does not
 * know yet that the trial ended (it ended while the app was open), the status is loaded again, so the trial-ended
 * screen covers the app. Several refused calls at once act once.
 */
export const showSandboxLocked = () => {
  if (handling) return
  handling = true
  // Loaded lazily: the sandbox store's API module imports the axios instances that call this.
  void import('./useSandboxStore')
    .then(async ({ default: store }) => {
      const { status, viewOnly } = store.getState()
      if (viewOnly || status?.locked) return
      await store.getState().load()
    })
    .finally(() => {
      setTimeout(() => {
        handling = false
      }, 2000)
    })
}
