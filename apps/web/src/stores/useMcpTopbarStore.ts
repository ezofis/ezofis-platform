import { create } from 'zustand'

export type McpPanelTab = 'can' | 'connect' | 'connected'

interface State {
  /** The "Connect AI" pop-up in the top bar is open. */
  opened: boolean
  tab: McpPanelTab
  close: () => void
  /** Opens the pop-up, for example from the dashboard's "Ask your own AI" strip. */
  open: (tab?: McpPanelTab) => void
  setTab: (tab: McpPanelTab) => void
}

const useMcpTopbarStore = create<State>((set) => ({
  opened: false,
  tab: 'connect',
  close: () => set({ opened: false }),
  open: (tab) => set((s) => ({ opened: true, tab: tab ?? s.tab })),
  setTab: (tab) => set({ tab }),
}))

export default useMcpTopbarStore
