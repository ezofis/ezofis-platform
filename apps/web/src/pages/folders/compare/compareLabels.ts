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
