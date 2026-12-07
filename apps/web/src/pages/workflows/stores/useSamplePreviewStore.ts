import { create } from 'zustand'
import { persist } from 'zustand/middleware'

interface SamplePreviewState {
  /** Show the design's sample-data previews (run history, failures, MCP servers) in step panels. */
  on: boolean
  toggle: () => void
}

/** Off by default; remembered in this browser only. */
const useSamplePreviewStore = create<SamplePreviewState>()(
  persist(
    (set) => ({
      on: false,
      toggle: () => set((s) => ({ on: !s.on })),
    }),
    { name: 'workflow-builder-sample-preview' },
  ),
)

export default useSamplePreviewStore

export const useSamplePreviewOn = () => useSamplePreviewStore((s) => s.on)
