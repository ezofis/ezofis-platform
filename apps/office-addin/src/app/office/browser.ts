/** Opens a link in the user's browser, outside Office (works in Outlook and Word). */
export function openInBrowser(url: string): void {
  const ui = Office.context?.ui as (Office.UI & { openBrowserWindow?: (url: string) => void }) | undefined
  if (ui?.openBrowserWindow) ui.openBrowserWindow(url)
  else window.open(url, '_blank', 'noopener')
}
