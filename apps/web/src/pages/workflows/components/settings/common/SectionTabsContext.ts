import { createContext } from 'react'

/** The routing parts a tabbed panel shows on their own tabs. */
export const ROUTING_TABS = {
  data: '__data',
  page: '__page',
  routes: '__routes',
} as const

/**
 * Set by SectionTabsPanel: the title of the section on the open tab (or a
 * ROUTING_TABS id), or a list of them when one tab holds several. Inside it, each SettingsSection shows only on its own tab,
 * without its collapsible header, and ConnectionsRouting shows only the part
 * for the open tab. Null everywhere else, so other layouts are unchanged.
 */
export const SectionTabsContext = createContext<null | string | string[]>(null)

/** Whether a section title (or ROUTING_TABS id) shows on the open tab. */
export function isOnOpenTab(open: null | string | string[], id: string) {
  return Array.isArray(open) ? open.includes(id) : open === id
}
