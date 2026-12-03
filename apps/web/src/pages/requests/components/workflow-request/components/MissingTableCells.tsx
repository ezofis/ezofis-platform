/* eslint-disable @typescript-eslint/no-explicit-any */
import { useLingui } from '@lingui/react/macro'
import Icon from '@/components/base/icon/Icon'
import { getRequiredTableCells } from '@/pages/form-builder/helpers/runtimeValidation'
import {
  getRowCountFromField,
  getRowLabelFromField,
  isRowsFromField,
  isSameForAllRows,
} from '@/pages/form-builder/helpers/tableRowsFromField'

// Rows listed before the rest are only counted
const MAX_ROWS_LISTED = 5

interface Props {
  field: any
  formModel: Record<string, any>
  value: unknown
}

// The required table cells still empty, row by row
const MissingTableCells = ({ field, formModel, value }: Props) => {
  const { t } = useLingui()
  const { missingRows } = getRequiredTableCells(field, value, formModel)
  if (missingRows.length === 0) return null

  const specific = field?.settings?.specific || {}
  const fromField = isRowsFromField(specific)
  // "Same for all" shows one row, copied to the others
  const sameForAll =
    fromField &&
    isSameForAllRows(
      specific,
      Array.isArray(value) ? value : [],
      getRowCountFromField(specific, formModel),
    )
  const rows = sameForAll ? missingRows.slice(0, 1) : missingRows
  const moreRows = rows.length - MAX_ROWS_LISTED

  const rowName = (rowIndex: number) => {
    if (sameForAll) return t`All`
    if (fromField) {
      return getRowLabelFromField(
        specific,
        specific.tableColumns || [],
        rowIndex,
      )
    }
    const fixed =
      specific.rowsType === 'FIXED'
        ? specific.tableFixedRowLabels?.[rowIndex]
        : undefined
    if (typeof fixed === 'string' && fixed.trim()) return fixed
    const rowNumber = rowIndex + 1
    return t`Row ${rowNumber}`
  }

  return (
    <div
      className='animate-in fade-in mt-2 flex items-start gap-2 rounded-lg border border-primary-5 bg-primary-1 px-3 py-2 text-12 text-gray-11 duration-200'
      role='status'
    >
      <Icon
        className='mt-0.5 size-3.5 shrink-0 text-primary-9'
        name='tabler:info-circle'
      />
      <div className='min-w-0 space-y-0.5'>
        <div className='font-semibold text-gray-13'>{t`Still to fill in this table`}</div>
        {rows.slice(0, MAX_ROWS_LISTED).map(({ columns, rowIndex }) => (
          <div className='break-words' key={rowIndex}>
            <span className='font-medium'>{rowName(rowIndex)}:</span>{' '}
            {columns.join(', ')}
          </div>
        ))}
        {moreRows > 0 && <div>{t`More rows to fill: ${moreRows}`}</div>}
      </div>
    </div>
  )
}

MissingTableCells.displayName = 'MissingTableCells'
export default MissingTableCells
