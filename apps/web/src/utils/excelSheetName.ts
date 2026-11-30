/** Excel's limit for a sheet name. */
export const SHEET_NAME_LIMIT = 31

/**
 * A name Excel accepts as a sheet name: the characters : \ / ? * [ ] become
 * spaces, no leading or trailing quote, and at most 31 characters (longer
 * names are cut). Export and import both use it, so a table field's sheet is
 * found again by its (cut) name.
 */
export const cleanSheetName = (name: string, fallback = 'Sheet') =>
  name
    .replace(/[:\\/?*[\]]/g, ' ')
    .replace(/^'+|'+$/g, '')
    .trim()
    .slice(0, SHEET_NAME_LIMIT)
    .trim() || fallback
