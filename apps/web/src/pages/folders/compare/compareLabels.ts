import { t } from '@lingui/core/macro'
import type {
  DocumentChange,
  FormatChange,
} from '../utils/documentCompare/types'

// Lingui's core macro: compiles outside components (the React macro's `t` must come from useLingui).

export const changeTypeLabel = (type: DocumentChange['type']) =>
  type === 'added' ? t`Added` : type === 'removed' ? t`Removed` : t`Modified`

/** "Number", "Image area", "Table cell" … */
export const categoryLabel = (change: DocumentChange) =>
  change.category === 'number'
    ? t`Number`
    : change.category === 'date'
      ? t`Date`
      : change.category === 'page'
        ? t`Page`
        : change.category === 'visual'
          ? t`Image area`
          : change.category === 'format'
            ? change.formatScope === 'document'
              ? t`Formatting · whole document`
              : t`Formatting`
            : change.inTable
              ? t`Table cell`
              : t`Text`

/**
 * Card title in plain words: what changed, named by its field when known.
 * "Employee Code changed", "Total added", "Page 2 removed", "Formatting changed" …
 */
export const changeTitle = (change: DocumentChange) => {
  // Spreadsheet cells come as "Sheet1!B2".
  const rawField = change.field
  const field = rawField?.includes('!') ? t`Cell ${rawField}` : rawField
  const pages = (
    change.type === 'removed' ? change.pagesA : change.pagesB
  ).join(', ')
  switch (change.category) {
    case 'format':
      if (change.formatScope === 'document') {
        const fontOnly = (change.formatChanges ?? []).every(
          (item) => item.kind === 'font',
        )
        return fontOnly
          ? t`Font changed across the document`
          : t`Formatting changed across the document`
      }
      return field ? t`${field}: formatting changed` : t`Formatting changed`
    case 'page':
      return change.type === 'added'
        ? t`Page ${pages} added`
        : t`Page ${pages} removed`
    case 'visual':
      return change.type === 'added'
        ? t`New image area`
        : change.type === 'removed'
          ? t`Image area removed`
          : t`Image area changed`
  }
  if (field) {
    return change.type === 'added'
      ? t`${field} added`
      : change.type === 'removed'
        ? t`${field} removed`
        : t`${field} changed`
  }
  if (change.type === 'added') return t`Text added`
  if (change.type === 'removed') return t`Text removed`
  switch (change.category) {
    case 'number':
      return t`Number changed`
    case 'date':
      return t`Date changed`
    default:
      return change.inTable ? t`Table value changed` : t`Text changed`
  }
}

/** "Regular → Bold", "Size 9 → 10.5", "Font Arial → Calibri" … */
export const formatChangeLabel = (change: FormatChange) => {
  switch (change.kind) {
    case 'bold':
      return change.to ? t`Regular → Bold` : t`Bold → Regular`
    case 'italic':
      return change.to ? t`Upright → Italic` : t`Italic → Upright`
    case 'size': {
      const from = change.from
      const to = change.to
      return t`Size ${from} → ${to}`
    }
    case 'font': {
      const from = change.from
      const to = change.to
      return t`Font ${from} → ${to}`
    }
  }
}
