/**
 * The text a list tab shows, given its internal key ("Closed") or that text
 * itself. The request header's chip must read the same as the tab.
 */
export const requestTabLabel = (
  tabs: readonly { label: string; value: string }[],
  tab: string,
): string =>
  tabs.find((item) => item.value === tab || item.label === tab)?.label || tab
