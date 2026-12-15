import { create } from 'zustand'
import type { ModuleTabId } from './ModuleTabs'

export type ModuleTabsTopbar = {
  mineCount?: number
  mineLabel: string
  templatesCount?: number
  value: ModuleTabId
  onChange: (value: ModuleTabId) => void
}

type State = {
  tabs: ModuleTabsTopbar | null
  clear: () => void
  set: (tabs: ModuleTabsTopbar) => void
}

/** The `My <Module> | Templates` tabs of the open list page, drawn in the top bar next to the page title. */
const useModuleTabsTopbarStore = create<State>((set) => ({
  tabs: null,
  clear: () => set({ tabs: null }),
  set: (tabs) => set({ tabs }),
}))

export default useModuleTabsTopbarStore
