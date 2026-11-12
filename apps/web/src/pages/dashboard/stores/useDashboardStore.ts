import { create } from 'zustand'

/** A dashboard the chat asked for: the designer opens on this source and generates it. */
export type DashboardChatRequest = {
  kind: 'repository' | 'workflow'
  prompt: string
  sourceId: string
  /** The name the chat used, to find the source when its id differs. */
  sourceName?: string
}

/** A step the chat asks the open Dashboard Designer to do. */
export type DashboardChatCommand = {
  /** Go back to the widgets step after the change. */
  back?: boolean
  disable?: string[]
  enable?: string[]
  id: number
  type: 'apply' | 'back' | 'cancel' | 'regenerate' | 'save' | 'set_widgets'
}

type DashboardState = {
  /** The chat is guiding the Designer: it reports each step back to the chat. */
  chatGuided: boolean
  chatCommand: DashboardChatCommand | null
  chatRequest: DashboardChatRequest | null
  currency: string
  drillAgingBucket: string | null
  drillStatus: string | null
  drillSupplier: string | null
  invoiceStatus: string
  repositoryId: string
  role: 'management' | 'ap'
  searchQuery: string
  supplierCategory: string
  /** Preset key (today, week, month, …) or custom:YYYY-MM-DD_YYYY-MM-DD */
  timeframe: string

  clearChatCommand: () => void
  resetFilters: () => void
  sendChatCommand: (command: Omit<DashboardChatCommand, 'id'>) => void
  setChatGuided: (chatGuided: boolean) => void
  setChatRequest: (request: DashboardChatRequest | null) => void
  setCurrency: (currency: string) => void
  setDrillAgingBucket: (bucket: string | null) => void
  setDrillStatus: (status: string | null) => void
  setDrillSupplier: (supplier: string | null) => void
  setInvoiceStatus: (status: string) => void
  setRepositoryId: (repositoryId: string) => void
  setRole: (role: 'management' | 'ap') => void
  setSearchQuery: (query: string) => void
  setSupplierCategory: (category: string) => void
  setTimeframe: (timeframe: string) => void
}

const useDashboardStore = create<DashboardState>()((set) => ({
  chatCommand: null,
  chatGuided: false,
  chatRequest: null,
  currency: '',
  drillAgingBucket: null,
  drillStatus: null,
  drillSupplier: null,
  invoiceStatus: '',
  repositoryId: 'ap',
  role: 'management',
  searchQuery: '',
  supplierCategory: '',
  timeframe: 'month', // "This Month"

  clearChatCommand: () => set({ chatCommand: null }),
  resetFilters: () =>
    set({
      currency: '',
      drillAgingBucket: null,
      drillStatus: null,
      drillSupplier: null,
      invoiceStatus: '',
      searchQuery: '',
      supplierCategory: '',
      timeframe: 'month',
    }),
  sendChatCommand: (command) =>
    set({ chatCommand: { ...command, id: Date.now() } }),
  setChatGuided: (chatGuided) =>
    set(chatGuided ? { chatGuided } : { chatCommand: null, chatGuided }),
  setChatRequest: (chatRequest) => set({ chatRequest }),
  setCurrency: (currency) => set({ currency }),
  setDrillAgingBucket: (drillAgingBucket) =>
    set({ drillAgingBucket, drillStatus: null, drillSupplier: null }),
  setDrillStatus: (drillStatus) =>
    set({ drillAgingBucket: null, drillStatus, drillSupplier: null }),
  setDrillSupplier: (drillSupplier) =>
    set({ drillAgingBucket: null, drillStatus: null, drillSupplier }),
  setInvoiceStatus: (invoiceStatus) => set({ invoiceStatus }),
  setRepositoryId: (repositoryId) => set({ repositoryId }),
  setRole: (role) =>
    set({
      drillAgingBucket: null,
      drillStatus: null,
      drillSupplier: null,
      role,
    }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setSupplierCategory: (supplierCategory) => set({ supplierCategory }),
  setTimeframe: (timeframe) => set({ timeframe }),
}))

export default useDashboardStore
