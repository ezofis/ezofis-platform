import { createContext } from 'react'

/** The routing parts a tabbed panel shows on their own tabs. */
export const ROUTING_TABS = {
  data: '__data',
  page: '__page',
  routes: '__routes',
} as const

/**
 * Set by LegacyAgentTabsPanel: the title of the section on the open tab (or a
 * ROUTING_TABS id). Inside it, each SettingsSection shows only on its own tab,
 * without its collapsible header, and ConnectionsRouting shows only the part
 * for the open tab. Null everywhere else, so other layouts are unchanged.
 */
export const SectionTabsContext = createContext<null | string>(null)
