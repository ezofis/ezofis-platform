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

/**
 * Sample previews are made-up front-end data with no API behind them, so they only ever show on a local dev server
 * (vite dev), never on a deployed build.
 */
export const SAMPLE_PREVIEWS_ALLOWED = import.meta.env.DEV

export const useSamplePreviewOn = () =>
  useSamplePreviewStore((s) => SAMPLE_PREVIEWS_ALLOWED && s.on)
