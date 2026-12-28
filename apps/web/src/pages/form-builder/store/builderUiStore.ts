import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { FieldSettingsTab } from '../components/common/fieldSettingsTabs'

/**
 * Which field settings UI the form builder shows. "new" is the tabbed panel
 * from the design and the only one users see; "classic" is the old accordion
 * panel, kept for the team to compare against. Both edit the same settings
 * through the same store actions, so a form saves the same either way.
 */
export type BuilderUi = 'classic' | 'new'

/**
 * Team only: with this browser storage key set to "1" the builder header
 * shows the Old UI / New UI switch. Without it everyone gets the new UI.
 * In the browser console: localStorage.setItem('ezofis-form-builder-old-ui', '1')
 */
export const OLD_UI_FLAG = 'ezofis-form-builder-old-ui'

export const canUseOldUi = () => {
  try {
    return localStorage.getItem(OLD_UI_FLAG) === '1'
  } catch {
    return false
  }
}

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
      // The old UI only opens for the team (see OLD_UI_FLAG).
      merge: (persisted, current) => ({
        ...current,
        ui:
          canUseOldUi() &&
          (persisted as Partial<BuilderUiState> | undefined)?.ui === 'classic'
            ? 'classic'
            : 'new',
      }),
      partialize: (state) => ({ ui: state.ui }),
    },
  ),
)
