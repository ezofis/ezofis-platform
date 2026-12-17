import { openSettingsPage } from './settingsNavigation'

/** A Settings › MCP tab to open on arrival. */
export type McpSettingsTab = 'apps' | 'connect' | 'setup'

export const MCP_SETTINGS_TAB_KEY = 'ezofis_mcp_settings_tab'
export const OPEN_MCP_TAB_EVENT = 'ezofis:open-mcp-tab'

/**
 * Opens Settings › MCP on a tab, from anywhere (the top-bar pop-up). The tab is saved first, because
 * Settings › MCP reads it when it mounts, and announced by an event for when it is already open.
 */
export function openMcpSettings(tab: McpSettingsTab) {
  try {
    sessionStorage.setItem(MCP_SETTINGS_TAB_KEY, tab)
  } catch {
    // ignore: the page opens on its usual tab
  }
  window.dispatchEvent(new CustomEvent(OPEN_MCP_TAB_EVENT, { detail: tab }))
  openSettingsPage('mcp')
}

/** The tab asked for by openMcpSettings, once: it is cleared when read. */
export function takeRequestedMcpTab(): McpSettingsTab | null {
  try {
    const tab = sessionStorage.getItem(MCP_SETTINGS_TAB_KEY)
    sessionStorage.removeItem(MCP_SETTINGS_TAB_KEY)
    return tab === 'apps' || tab === 'connect' || tab === 'setup' ? tab : null
  } catch {
    return null
  }
}
