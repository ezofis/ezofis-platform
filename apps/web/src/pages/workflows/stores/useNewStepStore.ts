import { create } from 'zustand'

/**
 * Steps added from the "+" menu in this session. Their panel opens with the
 * "New step" card until it is dismissed. Not saved with the workflow.
 */
interface NewStepState {
  ids: string[]
  add: (id: string) => void
  dismiss: (id: string) => void
}

const useNewStepStore = create<NewStepState>((set) => ({
  ids: [],
  add: (id) => set((s) => ({ ids: [...s.ids, id] })),
  dismiss: (id) => set((s) => ({ ids: s.ids.filter((x) => x !== id) })),
}))

export default useNewStepStore
