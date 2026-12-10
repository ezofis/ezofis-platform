import { create } from 'zustand'
import showToast from '@/components/base/toast/showToast'
import { setToLocalStorage } from '@/utils/local-storage'
import type {
  ItemState,
  PushKind,
  SandboxEnvironment,
  SandboxStatus,
} from './api'
import {
  createSandbox,
  getItemStates,
  getSandboxJob,
  getSandboxStatus,
  switchEnvironment,
} from './api'
import { rememberWorkspaceEnv, setupModeOf } from './firstSetup'
import { TRIAL_CARD_SHOWN_KEY } from './sandboxLocked'

const CHOICE_KEY = 'ezofis-env-choice'
const CHOOSER_SHOWN_KEY = 'ezofis-env-chooser-shown'
/** Set while the last status said the trial ended, so a reload covers the app until the status is back. */
const LOCKED_KEY = 'ezofis-trial-locked'

type Store = {
  /** Create sandbox keeps running after the progress screen is closed ("Run in background"). */
  bgCreating: boolean
  chooserOpen: boolean
  /** "Create a sandbox?" screen: says what will happen; Proceed starts it. */
  confirmCreateOpen: boolean
  /** Per kind: item id → new | changed | same (as App). */
  itemStates: Partial<Record<PushKind, Record<string, ItemState>>>
  /**
   * The last status said the trial ended: the app stays covered (spinner) until this load's status arrives, so the
   * landing page does not show for a moment before the trial-ended screen.
   */
  lockedCover: boolean
  /** New account that chose "start in Sandbox": a short "getting ready" screen, then straight into the sandbox. */
  preparingOpen: boolean
  /** Create sandbox progress screen. */
  progressOpen: boolean
  /** "Push everything to App" dialog (sandbox). */
  pushAllOpen: boolean
  /** Item waiting for the Push to App confirm dialog. */
  pushTarget: null | { id: string; kind: PushKind; name: string }
  /**
   * First load of this tab after sign-in: true until the status says which workspace to open. While true the app is
   * covered, so a sign-in that belongs in the sandbox does not show the App for a moment before switching.
   */
  routingSignIn: boolean
  status: SandboxStatus | null
  switching: boolean
  /** "See what you built" after the trial ended: read only, no ended screen. */
  viewOnly: boolean
  /** Creates the sandbox (if needed) and opens it, with no confirm screen. */
  askCreateSandbox: () => void
  closeChooser: () => void
  /**
   * Creates the (empty) sandbox of this App if it has none, waits for it and switches into it, with no screen of
   * its own (the caller shows its own loading state). Returns an error text, or '' while the page reloads.
   */
  createAndOpenSandbox: () => Promise<string>
  /** Starts Create sandbox and opens the progress screen. Returns an error text or ''. */
  createSandbox: () => Promise<string>
  load: () => Promise<void>
  loadItemStates: (kind: PushKind, force?: boolean) => Promise<void>
  /**
   * The one entry point for Upgrade (trial chip, trial-ended screen, user menu, Settings): opens Settings →
   * License & Subscription in the App. While the trial has ended or navigation is locked, only /upgrade is reachable,
   * so the same screen opens there instead.
   */
  openUpgrade: () => void
  setOpen: (
    patch: Partial<
      Pick<
        Store,
        | 'bgCreating'
        | 'chooserOpen'
        | 'confirmCreateOpen'
        | 'lockedCover'
        | 'preparingOpen'
        | 'progressOpen'
        | 'pushAllOpen'
        | 'routingSignIn'
        | 'viewOnly'
      >
    >,
  ) => void
  setPushTarget: (target: Store['pushTarget']) => void
  setStatus: (status: SandboxStatus) => void
  /** Swaps to the paired tenant and reloads the app at `path` (default "/"). */
  switchTo: (
    target: SandboxEnvironment,
    remember?: boolean,
    path?: string,
  ) => Promise<string>
}

const safe = <T>(fn: () => T, fallback: T): T => {
  try {
    return fn()
  } catch {
    return fallback
  }
}

export const getRememberedEnv = () =>
  safe(
    () => localStorage.getItem(CHOICE_KEY) as SandboxEnvironment | null,
    null,
  )

const inFlight = new Set<PushKind>()

const rememberLocked = (locked: boolean) =>
  safe(
    () =>
      locked
        ? localStorage.setItem(LOCKED_KEY, '1')
        : localStorage.removeItem(LOCKED_KEY),
    undefined,
  )

const createSandboxStore = () =>
  create<Store>()((set, get) => ({
    bgCreating: false,
    chooserOpen: false,
    confirmCreateOpen: false,
    itemStates: {},
    lockedCover: safe(() => localStorage.getItem(LOCKED_KEY) === '1', false),
    preparingOpen: false,
    progressOpen: false,
    pushAllOpen: false,
    pushTarget: null,
    routingSignIn: safe(
      () => sessionStorage.getItem(CHOOSER_SHOWN_KEY) !== '1',
      false,
    ),
    status: null,
    switching: false,
    viewOnly: false,

    // No "Create your sandbox?" screen: every Create / Open Sandbox button creates it (empty) and opens it on its
    // own setup page, with the demo data and sample invoices.
    askCreateSandbox: () => {
      showToast({ message: 'Opening your sandbox…', variant: 'success' })
      void get()
        .createAndOpenSandbox()
        .then((error) => {
          if (error) showToast({ message: error, variant: 'error' })
        })
    },

    closeChooser: () => {
      safe(() => sessionStorage.setItem(CHOOSER_SHOWN_KEY, '1'), undefined)
      set({ chooserOpen: false })
    },

    createAndOpenSandbox: async () => {
      if (get().status?.canSwitch) return get().switchTo('sandbox')
      const { data: started, error } = await createSandbox()
      // Already being created (e.g. a second click): just wait for it.
      if (!started && !/already being created/i.test(error)) return error
      // Usually a few seconds; give up after 5 minutes.
      for (let i = 0; i < 150; i += 1) {
        await new Promise((r) => setTimeout(r, 2000))
        const { data: job } = await getSandboxJob()
        if (job?.status === 'failed')
          return job.error || 'Could not create your sandbox. Please try again.'
        if (job?.status === 'done') return get().switchTo('sandbox')
      }
      return 'Creating your sandbox is taking longer than usual. Try again in a few minutes.'
    },

    createSandbox: async () => {
      const { data, error } = await createSandbox()
      if (!data) return error
      set({ confirmCreateOpen: false, progressOpen: true })
      return ''
    },

    load: async () => {
      const { data } = await getSandboxStatus()
      if (!data) {
        // No status (yet): never keep the app covered for it.
        if (get().routingSignIn || get().lockedCover)
          set({ lockedCover: false, routingSignIn: false })
        return
      }
      rememberWorkspaceEnv(data.tenantId, data.environment, setupModeOf(data))
      rememberLocked(data.locked)
      set({ lockedCover: false, status: data })
      // Sign-in: while the App's own setup is not finished and it has a sandbox, open the sandbox. Once the App is
      // configured, sign-in stays in the App. Only once per sign-in: an explicit Switch to App is never undone.
      const switchedThisSession = safe(
        () => sessionStorage.getItem(CHOOSER_SHOWN_KEY) === '1',
        false,
      )
      if (
        data.environment === 'live' &&
        data.openSandboxFirst &&
        data.canSwitch &&
        !switchedThisSession &&
        !get().switching
      ) {
        // The cover stays up until the reload into the sandbox; if the switch fails, show the App.
        void get()
          .switchTo('sandbox')
          .then((error) => {
            if (error) set({ routingSignIn: false })
          })
        return
      }
      if (get().routingSignIn) {
        // Sign-in stays here: decided once for this tab, so a reload is not covered again.
        safe(() => sessionStorage.setItem(CHOOSER_SHOWN_KEY, '1'), undefined)
        set({ routingSignIn: false })
      }
    },
    loadItemStates: async (kind, force) => {
      if (inFlight.has(kind) || (!force && get().itemStates[kind])) return
      inFlight.add(kind)
      const { data } = await getItemStates(kind)
      inFlight.delete(kind)
      if (data) set((s) => ({ itemStates: { ...s.itemStates, [kind]: data } }))
    },

    openUpgrade: () => {
      const { status, viewOnly } = get()
      // Trial ended: the trial-ended screen covers every page but /upgrade.
      const trialEnded = Boolean(status?.locked || viewOnly)
      // Upgrading belongs to the App: from a sandbox, switch to the App and open it there.
      if (status?.environment === 'sandbox') {
        void get().switchTo(
          'live',
          false,
          trialEnded ? '/upgrade' : '/settings?page=license',
        )
        return
      }
      // Lazy imports: the router imports the route tree, which imports this store.
      void Promise.all([
        import('@/lib/tanstack-router/router'),
        import('@/pages/settings/helpers/settingsNavigation'),
        import('@/pages/dashboard/workflows/accounts-payable/stores/useSetupStore'),
      ]).then(
        ([{ router }, { openSettingsPage }, { shouldLockAppNavigation }]) => {
          if (trialEnded || shouldLockAppNavigation())
            return router.navigate({ to: '/upgrade' })
          openSettingsPage('license')
          return router.navigate({
            search: { page: 'license' },
            to: '/settings',
          })
        },
      )
    },

    /** Swaps the token to the paired tenant and reloads the app there. Returns an error text or ''. */
    switchTo: async (target, remember, path) => {
      safe(() => sessionStorage.setItem(CHOOSER_SHOWN_KEY, '1'), undefined)
      if (remember)
        safe(() => localStorage.setItem(CHOICE_KEY, target), undefined)
      if (get().status?.environment === target) {
        set({ chooserOpen: false })
        return ''
      }
      set({ switching: true })
      const { data, error } = await switchEnvironment()
      if (!data) {
        set({ switching: false })
        return error
      }
      const identity = { ...data.login, tenantId: data.tenantId }
      setToLocalStorage(identity, 'identity')
      setToLocalStorage(String(data.tenantId), 'tenantId', 'STRING')
      safe(() => localStorage.removeItem('session'), undefined)
      // Processing request jobs of this workspace (their ids mean nothing in the other one).
      safe(() => localStorage.removeItem('v6_job_mappings'), undefined)
      safe(() => localStorage.removeItem('v6_job_statuses'), undefined)
      safe(() => localStorage.removeItem('isApSetUpCompleted'), undefined)
      safe(
        () => localStorage.removeItem('restrictNavigationUntilApSetup'),
        undefined,
      )
      // Short pause so a progress bar showing on this page (onboarding's "workspace is active") can fill before the reload.
      // Not for the sign-in switch into the sandbox: nothing is showing then, and the pause only delays the sandbox.
      if (!get().routingSignIn) await new Promise((r) => setTimeout(r, 500))
      // Everything this tab keeps in sessionStorage belongs to the workspace it is in: the open request (ticket),
      // selected workflow, folder, settings page, the "user session fetched" flag (left over, the name showed "U")...
      // The reload keeps sessionStorage, so a sandbox ticket left open reappeared in the App after its setup. Drop it
      // all, right before the reload so nothing on this page writes it back, and keep only the flag that says the
      // user already switched (so sign-in does not send them back).
      // Also keep "the trial-ended screen was shown" (once per sign-in, not once per workspace switch).
      const cardShown = safe(
        () => sessionStorage.getItem(TRIAL_CARD_SHOWN_KEY),
        null,
      )
      safe(() => sessionStorage.clear(), undefined)
      safe(() => sessionStorage.setItem(CHOOSER_SHOWN_KEY, '1'), undefined)
      if (cardShown)
        safe(
          () => sessionStorage.setItem(TRIAL_CARD_SHOWN_KEY, cardShown),
          undefined,
        )
      // Replace (not push) the history entry: Back after a switch must not reload the other workspace's page.
      globalThis.location.replace(path ?? '/')
      return ''
    },

    setOpen: (patch) => set(patch),

    setPushTarget: (pushTarget) => set({ pushTarget }),

    setStatus: (status) => {
      rememberWorkspaceEnv(
        status.tenantId,
        status.environment,
        setupModeOf(status),
      )
      rememberLocked(status.locked)
      set({ status })
    },
  }))

// Dev server only: after a live code update Vite can load this file twice, and a screen using the second, empty copy
// (the sandbox top bar) would disappear. Every copy shares one store; a page reload picks up changes made in here.
const useSandboxStore: ReturnType<typeof createSandboxStore> =
  import.meta.hot?.data?.store ?? createSandboxStore()
if (import.meta.hot?.data) import.meta.hot.data.store = useSandboxStore

export default useSandboxStore
