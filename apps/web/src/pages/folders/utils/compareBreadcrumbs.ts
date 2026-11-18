/**
 * Folder path (breadcrumb) of a document, kept when the user opens the version comparison so
 * the compare page can show "Folders › … › folder › file" too. Session storage, so it also
 * survives a reload of the compare page; it is only a display aid, never required.
 */

export type FolderPathItem = { key: string; label: string }

const storageKey = (itemId: string) => `ezofis.compare.path.${itemId}`

export const saveCompareFolderPath = (
  itemId: string,
  path: FolderPathItem[],
) => {
  try {
    sessionStorage.setItem(storageKey(itemId), JSON.stringify(path))
  } catch {
    // Storage unavailable (private mode, quota): the breadcrumb just shows less.
  }
}

export const loadCompareFolderPath = (itemId: string): FolderPathItem[] => {
  try {
    const raw = sessionStorage.getItem(storageKey(itemId))
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed)
      ? parsed.filter(
          (item): item is FolderPathItem =>
            Boolean(item) &&
            typeof item.key === 'string' &&
            typeof item.label === 'string',
        )
      : []
  } catch {
    return []
  }
}
