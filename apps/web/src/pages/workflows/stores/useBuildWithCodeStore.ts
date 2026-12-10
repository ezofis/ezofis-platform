import { create } from 'zustand'
import useAskAiStore from './useAskAiStore'
import useWorkflowStore from './useWorkflowStore'

/** Whether the "Build with code" guide is open in the right-hand panel. */
interface BuildWithCodeStore {
  isOpen: boolean
  close: () => void
  toggle: () => void
}

const useBuildWithCodeStore = create<BuildWithCodeStore>()((set, get) => ({
  isOpen: false,
  close: () => set({ isOpen: false }),
  toggle: () => {
    if (get().isOpen) return set({ isOpen: false })
    // It takes the step panel's place on the right.
    const workflow = useWorkflowStore.getState()
    workflow.closePanel()
    workflow.closeSettings()
    // Only one AI entry point is open at a time.
    useAskAiStore.getState().close()
    set({ isOpen: true })
  },
}))

export default useBuildWithCodeStore
