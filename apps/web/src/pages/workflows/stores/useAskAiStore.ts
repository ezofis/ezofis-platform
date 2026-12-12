import { create } from 'zustand'
import useBuildWithCodeStore from './useBuildWithCodeStore'

/** The canvas ask bar in full, or collapsed to a small pill. */
export type AskAiBarView = 'full' | 'minimized'

const VIEW_KEY = 'ezofis.askAiBar.view'
const readView = (): AskAiBarView => {
  try {
    return localStorage.getItem(VIEW_KEY) === 'minimized' ? 'minimized' : 'full'
  } catch {
    return 'full'
  }
}
const saveView = (view: AskAiBarView) => {
  try {
    localStorage.setItem(VIEW_KEY, view)
  } catch {
    // private mode: the choice just isn't remembered
  }
}

/** Whether the canvas ask bar is open, and the question it is answering. */
interface AskAiStore {
  /** Goes up on every question, so asking the same words again asks again. */
  askId: number
  /** Collapsed by the add-step menu (not by the person): undone when it closes. */
  autoMinimized: boolean
  isOpen: boolean
  question: null | string
  /** The person's own choice is remembered per browser. */
  view: AskAiBarView
  ask: (question: string) => void
  /** The add-step menu opened: collapse the bar if it is showing in full. */
  autoMinimize: () => void
  /** The add-step menu closed: bring the bar back only if the menu collapsed it. */
  autoRestore: () => void
  close: () => void
  minimize: () => void
  open: () => void
  reset: () => void
  restore: () => void
  toggle: () => void
}

const useAskAiStore = create<AskAiStore>()((set) => ({
  askId: 0,
  autoMinimized: false,
  isOpen: false,
  question: null,
  view: readView(),
  ask: (question) => {
    useBuildWithCodeStore.getState().close()
    saveView('full')
    set((s) => ({
      askId: s.askId + 1,
      autoMinimized: false,
      isOpen: true,
      question,
      view: 'full',
    }))
  },
  autoMinimize: () =>
    set((s) =>
      s.view === 'full' ? { autoMinimized: true, view: 'minimized' } : {},
    ),
  autoRestore: () =>
    set((s) => (s.autoMinimized ? { autoMinimized: false, view: 'full' } : {})),
  close: () => set({ isOpen: false, question: null }),
  minimize: () => {
    saveView('minimized')
    set({ autoMinimized: false, isOpen: false, view: 'minimized' })
  },
  open: () => {
    // Only one AI entry point is open at a time.
    useBuildWithCodeStore.getState().close()
    set({ isOpen: true })
  },
  reset: () => set({ question: null }),
  restore: () => {
    saveView('full')
    set({ autoMinimized: false, view: 'full' })
  },
  toggle: () =>
    set((s) => {
      // Collapsed: the header's AI button brings it back, open.
      if (s.view !== 'full') {
        saveView('full')
        return { autoMinimized: false, isOpen: true, view: 'full' }
      }
      return s.isOpen ? { isOpen: false, question: null } : { isOpen: true }
    }),
}))

export default useAskAiStore
