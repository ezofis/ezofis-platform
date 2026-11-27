/**
 * Folder "Version Strategy" display setting. The wizard shows labels; the API stores
 * `LATEST` / `ALL` / `HISTORY_PANEL` in the folder's `versionDisplayMode`. With `LATEST`
 * the folder's file list returns only the newest version of each file
 * (invoice.pdf, invoice_v2.pdf → invoice_v2.pdf).
 */
export const VERSION_DISPLAY_OPTIONS = [
  'Show Latest Version Only',
  'Show All Versions',
  'Version History Panel',
] as const

export type VersionDisplayLabel = (typeof VERSION_DISPLAY_OPTIONS)[number]

export const DEFAULT_VERSION_DISPLAY: VersionDisplayLabel =
  'Show Latest Version Only'

const LABEL_TO_CODE: Record<VersionDisplayLabel, string> = {
  'Show All Versions': 'ALL',
  'Show Latest Version Only': 'LATEST',
  'Version History Panel': 'HISTORY_PANEL',
}

/** Wizard label → API code; undefined for an unknown label (the API then keeps its value). */
export const versionDisplayLabelToCode = (label: string | null | undefined) =>
  LABEL_TO_CODE[label as VersionDisplayLabel]

/**
 * API code → wizard label. A folder saved before this setting existed has no value and has
 * always listed every version, so it shows as "Show All Versions".
 */
export const versionDisplayCodeToLabel = (
  code: unknown,
): VersionDisplayLabel => {
  const value = String(code ?? '')
    .trim()
    .toUpperCase()
  if (value === 'LATEST') return 'Show Latest Version Only'
  if (value === 'HISTORY_PANEL') return 'Version History Panel'
  return 'Show All Versions'
}
