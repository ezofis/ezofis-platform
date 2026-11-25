import { create } from 'zustand'
import { clampStep, LAST_STEP } from './guideModel'

/**
 * Where the person is in the guided first agent. Lives for the browser tab
 * (in memory) so it follows them across the Agents pages; it is not a record
 * of anything and the server never sees it.
 */
interface GuideState {
  open: boolean
  /** The agent the guide is about: the one made from the template. */
  slug: null | string
  step: number
  adopt: (slug: string) => void
  back: () => void
  close: () => void
  goTo: (step: number) => void
  next: () => void
  start: (slug?: null | string) => void
}

export const useAgentGuide = create<GuideState>()((set) => ({
  open: false,
  slug: null,
  step: 0,
  adopt: (slug) =>
    set((s) => (s.open && !s.slug ? { slug, step: Math.max(s.step, 1) } : {})),
  back: () => set((s) => ({ step: clampStep(s.step - 1) })),
  close: () => set({ open: false }),
  goTo: (step) => set({ step: clampStep(step) }),
  next: () =>
    set((s) =>
      s.step >= LAST_STEP ? { open: false } : { step: clampStep(s.step + 1) },
    ),
  start: (slug = null) => set({ open: true, slug, step: slug ? 1 : 0 }),
}))

export default useAgentGuide
