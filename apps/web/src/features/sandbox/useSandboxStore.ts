import { create } from 'zustand'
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
  getSandboxStatus,
  switchEnvironment,
} from './api'

const CHOICE_KEY = 'ezofis-env-choice'
const CHOOSER_SHOWN_KEY = 'ezofis-env-chooser-shown'

type Store = {
  /** Create sandbox keeps running after the progress screen is closed ("Run in background"). */
  bgCreating: boolean
  chooserOpen: boolean
  /** "Create a sandbox?" screen: says what will happen; Proceed starts it. */
  confirmCreateOpen: boolean
  /** Per kind: item id → new | changed | same (as App). */
  itemStates: Partial<Record<PushKind, Record<string, ItemState>>>
  /** New account that chose "start in Sandbox": a short "getting ready" screen, then straight into the sandbox. */
  preparingOpen: boolean
  /** Create sandbox progress screen. */
  progressOpen: boolean
  /** "Push everything to App" dialog (sandbox). */
  pushAllOpen: boolean
  /** Item waiting for the Push to App confirm dialog. */
  pushTarget: null | { id: string; kind: PushKind; name: string }
  status: SandboxStatus | null
  switching: boolean
  /** "See what you built" after the trial ended: read only, no ended screen. */
  viewOnly: boolean
  /** Opens the "Create a sandbox?" confirm screen (every Create sandbox button goes through it). */
  askCreateSandbox: () => void
  closeChooser: () => void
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
        | 'preparingOpen'
        | 'progressOpen'
        | 'pushAllOpen'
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

const createSandboxStore = () =>
  create<Store>()((set, get) => ({
    bgCreating: false,
    chooserOpen: false,
    confirmCreateOpen: false,
    itemStates: {},
    preparingOpen: false,
    progressOpen: false,
    pushAllOpen: false,
    pushTarget: null,
    status: null,
    switching: false,
    viewOnly: false,

    askCreateSandbox: () => set({ confirmCreateOpen: true }),

    closeChooser: () => {
      safe(() => sessionStorage.setItem(CHOOSER_SHOWN_KEY, '1'), undefined)
      set({ chooserOpen: false })
    },

    createSandbox: async () => {
      const { data, error } = await createSandbox()
      if (!data) return error
      set({ confirmCreateOpen: false, progressOpen: true })
      return ''
    },

    load: async () => {
      const { data } = await getSandboxStatus()
      if (!data) return
      // Sign-in always lands in the App; the sandbox is opened only from the App ⇄ Sandbox switcher in the top bar.
      // No "Where do you want to go?" screen and no automatic switch to a remembered environment.
      set({ status: data })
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
      // The other workspace has its own user session and its own first-run setup: drop this one's, so the next page
      // load fetches /userSession again (a leftover "already fetched" flag from sign-in left the name blank, "U").
      safe(
        () => sessionStorage.removeItem('ezofis.userSessionFetched'),
        undefined,
      )
      safe(() => localStorage.removeItem('isApSetUpCompleted'), undefined)
      safe(
        () => localStorage.removeItem('restrictNavigationUntilApSetup'),
        undefined,
      )
      globalThis.location.assign(path ?? '/')
      return ''
    },

    setOpen: (patch) => set(patch),

    setPushTarget: (pushTarget) => set({ pushTarget }),

    setStatus: (status) => set({ status }),
  }))

// Dev server only: after a live code update Vite can load this file twice, and a screen using the second, empty copy
// (the sandbox top bar) would disappear. Every copy shares one store; a page reload picks up changes made in here.
const useSandboxStore: ReturnType<typeof createSandboxStore> =
  import.meta.hot?.data.store ?? createSandboxStore()
if (import.meta.hot) import.meta.hot.data.store = useSandboxStore

export default useSandboxStore
