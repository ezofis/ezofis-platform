import { create } from 'zustand'

/** Per tenant, in the browser. Keyed by tenant id so a new tenant starts with a fresh guide. */
type Saved = {
  /** Step ids marked as done (by hand or detected). */
  done: string[]
  minimised: boolean
}

type Store = Saved & {
  /** Opens only from the header button (never by itself). */
  open: boolean
  tenantId: string
  close: () => void
  /** Reads the saved state of `tenantId` (no-op when it is already loaded). */
  loadTenant: (tenantId: string) => void
  markDone: (...ids: string[]) => void
  openPanel: () => void
  setMinimised: (minimised: boolean) => void
}

const EMPTY: Saved = { done: [], minimised: false }

const keyOf = (tenantId: string) => `ezofis-setup-guide:${tenantId}`

const read = (tenantId: string): Saved => {
  try {
    const raw = localStorage.getItem(keyOf(tenantId))
    if (!raw) return EMPTY
    const saved = JSON.parse(raw) as Partial<Saved>
    return {
      done: Array.isArray(saved.done) ? saved.done : [],
      minimised: Boolean(saved.minimised),
    }
  } catch {
    return EMPTY
  }
}

const useSetupGuideStore = create<Store>()((set, get) => {
  const save = (patch: Partial<Saved>) => {
    set(patch)
    const { done, minimised, tenantId } = get()
    if (!tenantId) return
    try {
      localStorage.setItem(keyOf(tenantId), JSON.stringify({ done, minimised }))
    } catch {
      // Storage full or blocked: keep the in-memory state.
    }
  }

  return {
    ...EMPTY,
    open: false,
    tenantId: '',

    close: () => set({ open: false }),

    loadTenant: (tenantId) => {
      if (!tenantId || get().tenantId === tenantId) return
      set({ ...read(tenantId), open: false, tenantId })
    },

    markDone: (...ids) => {
      const done = get().done
      const next = ids.filter((id) => !done.includes(id))
      if (next.length) save({ done: [...done, ...next] })
    },

    openPanel: () => {
      save({ minimised: false })
      set({ open: true })
    },

    setMinimised: (minimised) => save({ minimised }),
  }
})

export default useSetupGuideStore
