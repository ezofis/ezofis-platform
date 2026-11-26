import { create } from 'zustand'

/** Per tenant, in the browser. Keyed by tenant id so a new tenant starts with a fresh guide. */
type Saved = {
  /** Opened automatically once already (first visit after sign-up). */
  autoOpened: boolean
  /** "Don't show again": no auto-open; the header button stays. */
  dismissed: boolean
  /** Step ids marked as done (by hand or detected). */
  done: string[]
  minimised: boolean
}

type Store = Saved & {
  open: boolean
  tenantId: string
  close: () => void
  dismiss: () => void
  /** Reads the saved state of `tenantId` (no-op when it is already loaded). */
  loadTenant: (tenantId: string) => void
  markDone: (...ids: string[]) => void
  openPanel: (auto?: boolean) => void
  setMinimised: (minimised: boolean) => void
}

const EMPTY: Saved = {
  autoOpened: false,
  dismissed: false,
  done: [],
  minimised: false,
}

const keyOf = (tenantId: string) => `ezofis-setup-guide:${tenantId}`

const read = (tenantId: string): Saved => {
  try {
    const raw = localStorage.getItem(keyOf(tenantId))
    return raw ? { ...EMPTY, ...(JSON.parse(raw) as Partial<Saved>) } : EMPTY
  } catch {
    return EMPTY
  }
}

const useSetupGuideStore = create<Store>()((set, get) => {
  const save = (patch: Partial<Saved>) => {
    set(patch)
    const { autoOpened, dismissed, done, minimised, tenantId } = get()
    if (!tenantId) return
    try {
      localStorage.setItem(
        keyOf(tenantId),
        JSON.stringify({ autoOpened, dismissed, done, minimised }),
      )
    } catch {
      // Storage full or blocked: keep the in-memory state.
    }
  }

  return {
    ...EMPTY,
    open: false,
    tenantId: '',

    close: () => set({ open: false }),

    dismiss: () => {
      save({ dismissed: true })
      set({ open: false })
    },

    loadTenant: (tenantId) => {
      if (!tenantId || get().tenantId === tenantId) return
      set({ ...read(tenantId), open: false, tenantId })
    },

    markDone: (...ids) => {
      const done = get().done
      const next = ids.filter((id) => !done.includes(id))
      if (next.length) save({ done: [...done, ...next] })
    },

    openPanel: (auto) => {
      if (auto) save({ autoOpened: true })
      else save({ minimised: false })
      set({ open: true })
    },

    setMinimised: (minimised) => save({ minimised }),
  }
})

export default useSetupGuideStore
