import { create } from 'zustand'
import useBuildWithCodeStore from './useBuildWithCodeStore'

/** Whether the canvas ask bar is open, and the question it is answering. */
interface AskAiStore {
  /** Goes up on every question, so asking the same words again asks again. */
  askId: number
  isOpen: boolean
  question: null | string
  ask: (question: string) => void
  close: () => void
  open: () => void
  reset: () => void
  toggle: () => void
}

const useAskAiStore = create<AskAiStore>()((set) => ({
  askId: 0,
  isOpen: false,
  question: null,
  ask: (question) => {
    useBuildWithCodeStore.getState().close()
    set((s) => ({ askId: s.askId + 1, isOpen: true, question }))
  },
  close: () => set({ isOpen: false, question: null }),
  open: () => {
    // Only one AI entry point is open at a time.
    useBuildWithCodeStore.getState().close()
    set({ isOpen: true })
  },
  reset: () => set({ question: null }),
  toggle: () =>
    set((s) =>
      s.isOpen ? { isOpen: false, question: null } : { isOpen: true },
    ),
}))

export default useAskAiStore
