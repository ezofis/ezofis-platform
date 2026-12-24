import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { FieldSettingsTab } from '../components/common/fieldSettingsTabs'

/**
 * Which field settings UI the form builder shows. "new" is the tabbed panel
 * from the design; "classic" is the old accordion panel. Both edit the same
 * settings through the same store actions, so a form saves the same either
 * way. The choice is kept per browser while the team compares the two.
 */
export type BuilderUi = 'classic' | 'new'

interface BuilderUiState {
  /** The open tab of the new field panel (not kept between visits). */
  fieldTab: FieldSettingsTab
  ui: BuilderUi
  setFieldTab: (tab: FieldSettingsTab) => void
  setUi: (ui: BuilderUi) => void
}

export const useBuilderUiStore = create<BuilderUiState>()(
  persist(
    (set) => ({
      fieldTab: 'setup',
      ui: 'new',
      setFieldTab: (fieldTab) => set({ fieldTab }),
      setUi: (ui) => set({ ui }),
    }),
    {
      name: 'ezofis-form-builder-ui',
      partialize: (state) => ({ ui: state.ui }),
    },
  ),
)
