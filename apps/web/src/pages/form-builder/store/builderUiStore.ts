import { create } from 'zustand'
import { persist } from 'zustand/middleware'

/**
 * Which field settings UI the form builder shows. "new" is the tabbed panel
 * from the design; "classic" is the old accordion panel. Both edit the same
 * settings through the same store actions, so a form saves the same either
 * way. The choice is kept per browser while the team compares the two.
 */
export type BuilderUi = 'classic' | 'new'

interface BuilderUiState {
  ui: BuilderUi
  setUi: (ui: BuilderUi) => void
}

export const useBuilderUiStore = create<BuilderUiState>()(
  persist(
    (set) => ({
      ui: 'new',
      setUi: (ui) => set({ ui }),
    }),
    { name: 'ezofis-form-builder-ui' },
  ),
)
