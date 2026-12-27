type SuggestedField = {
  dataType: string
  fieldName: string
  includeInFolderStructure: boolean
}

const CATEGORY = /\b(status|type|category|department|priority|currency)\b/i
const IDENTIFIER = /\b(number|no|id|reference|ref|title|code)\b/i

/**
 * The last "Structure" field names each file. A suggestion that ends on a category (a status, a type) would give
 * different documents the same name, so an identifier such as the invoice number is added as the last one.
 * Suggested dropdowns have no choices yet, so they become text: a required, empty dropdown is a dead end.
 */
export const fixSuggestedFields = <T extends SuggestedField>(
  fields: T[],
): T[] => {
  const folder = fields.filter((f) => f.includeInFolderStructure)
  const last = folder[folder.length - 1]
  const details = fields.filter((f) => !f.includeInFolderStructure)
  const naming =
    last && CATEGORY.test(last.fieldName)
      ? (details.find((f) => IDENTIFIER.test(f.fieldName)) ??
        details.find((f) => /\bname\b/i.test(f.fieldName)))
      : undefined
  const ordered = naming
    ? [
        ...folder,
        { ...naming, includeInFolderStructure: true, isMandatory: true },
        ...details.filter((f) => f !== naming),
      ]
    : fields
  return ordered.map((f) =>
    f.dataType === 'SINGLE_SELECT' ? { ...f, dataType: 'SHORT_TEXT' } : f,
  )
}
