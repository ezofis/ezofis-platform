import { create } from 'zustand'
import { saveSetupGuideSteps } from '@/api/v6/setupGuide'
import authUserStore from '@/stores/authUserStore'

/**
 * Finished steps are saved on the server per user (returned by /userSession as `setupGuideSteps`).
 * The browser keeps a copy, keyed by tenant and user, so the guide shows at once and steps that
 * could not be saved (offline, error) are sent again the next time the guide loads.
 */
type Saved = {
  /** Step ids marked as done (by hand or detected). */
  done: string[]
  minimised: boolean
}

type Store = Saved & {
  /** Opens only from the header button (never by itself). */
  open: boolean
  /** `tenantId:userId` of the loaded guide. */
  owner: string
  close: () => void
  /**
   * Loads the guide of this user in this tenant: the browser copy plus the steps from the user session.
   * Steps only the browser knows are sent to the server.
   */
  load: (
    tenantId: string,
    userId: string,
    serverSteps?: null | string[],
  ) => void
  markDone: (...ids: string[]) => void
  openPanel: () => void
  setMinimised: (minimised: boolean) => void
}

const EMPTY: Saved = { done: [], minimised: false }

const keyOf = (owner: string) => `ezofis-setup-guide:${owner}`
/** Before progress was saved per user, the browser copy was per tenant. */
const legacyKeyOf = (tenantId: string) => `ezofis-setup-guide:${tenantId}`

const read = (key: string): null | Saved => {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return null
    const saved = JSON.parse(raw) as Partial<Saved>
    return {
      done: Array.isArray(saved.done) ? saved.done : [],
      minimised: Boolean(saved.minimised),
    }
  } catch {
    return null
  }
}

/**
 * Sends steps to the server and keeps the stored session in step with the reply. On failure they stay
 * in the browser copy and go again on the next load.
 */
const push = async (ids: string[]) => {
  if (!ids.length) return
  const { data } = await saveSetupGuideSteps(ids)
  const { session, setSession } = authUserStore.getState()
  if (data && session) setSession({ ...session, setupGuideSteps: data })
}

const useSetupGuideStore = create<Store>()((set, get) => {
  const save = (patch: Partial<Saved>) => {
    set(patch)
    const { done, minimised, owner } = get()
    if (!owner) return
    try {
      localStorage.setItem(keyOf(owner), JSON.stringify({ done, minimised }))
    } catch {
      // Storage full or blocked: keep the in-memory state.
    }
  }

  return {
    ...EMPTY,
    open: false,
    owner: '',

    close: () => set({ open: false }),

    load: (tenantId, userId, serverSteps) => {
      if (!tenantId || !userId) return
      const owner = `${tenantId}:${userId}`
      const server = Array.isArray(serverSteps) ? serverSteps : []

      if (get().owner === owner) {
        // Same user: only add steps the server has that this browser does not (e.g. done on another device).
        const missing = server.filter((id) => !get().done.includes(id))
        if (missing.length) save({ done: [...get().done, ...missing] })
        return
      }

      const local = read(keyOf(owner)) ?? read(legacyKeyOf(tenantId)) ?? EMPTY
      const done = [...new Set([...server, ...local.done])]
      set({ open: false, owner })
      save({ done, minimised: local.minimised })
      void push(local.done.filter((id) => !server.includes(id)))
    },

    markDone: (...ids) => {
      const done = get().done
      const next = ids.filter((id) => !done.includes(id))
      if (!next.length) return
      save({ done: [...done, ...next] })
      void push(next)
    },

    openPanel: () => {
      save({ minimised: false })
      set({ open: true })
    },

    setMinimised: (minimised) => save({ minimised }),
  }
})

export default useSetupGuideStore
