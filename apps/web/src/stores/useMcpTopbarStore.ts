import { create } from 'zustand'

export type McpPanelTab = 'can' | 'connect' | 'connected'

interface State {
  /** The "Connect AI" pop-up in the top bar is open. */
  opened: boolean
  /**
   * The Sandbox tip ("Practise first in your Sandbox") is still to be shown or is showing. Both hints sit in the same
   * corner of the top bar, so the "Connect AI" tip waits until this is false.
   */
  sandboxTipPending: boolean
  tab: McpPanelTab
  close: () => void
  /** Opens the pop-up, for example from the dashboard's "Ask your own AI" strip. */
  open: (tab?: McpPanelTab) => void
  setSandboxTipPending: (pending: boolean) => void
  setTab: (tab: McpPanelTab) => void
}

const useMcpTopbarStore = create<State>((set) => ({
  opened: false,
  sandboxTipPending: false,
  tab: 'connect',
  close: () => set({ opened: false }),
  open: (tab) => set((s) => ({ opened: true, tab: tab ?? s.tab })),
  setSandboxTipPending: (sandboxTipPending) => set({ sandboxTipPending }),
  setTab: (tab) => set({ tab }),
}))

export default useMcpTopbarStore
