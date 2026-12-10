import { useLingui } from '@lingui/react/macro'
import type { DataTableColumn } from '@/api/v6/dataTables'
import Icon from '@/components/base/icon/Icon'
import { toNestedRows } from './tableHelpers'

/**
 * The first source records as they will look in the table: one column per
 * mapped table column, read live from the current mapping.
 */
export default function ColumnsPreview({
  columns,
  rowCount,
  rows,
}: {
  columns: DataTableColumn[]
  rowCount: number
  rows: Array<Record<string, null | string>>
}) {
  const { t } = useLingui()
  const shown = columns.filter((column) => column.label.trim())
  const sampleCount = rows.length
  if (!sampleCount || !shown.length) return null

  const cell = (
    column: DataTableColumn,
    row: Record<string, null | string>,
  ) => {
    const value = column.sourceField ? row[column.sourceField] : null
    if (value === null || value === undefined || value === '') return '-'
    if (column.type === 'TABLE') {
      const count = toNestedRows(value).length
      return count === 1 ? t`1 row` : count ? t`${count} rows` : '-'
    }
    if (column.type === 'BOOLEAN') return value === 'true' ? '✓' : '✗'
    return value
  }

  return (
    <div className='flex flex-col gap-2'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <p className='flex items-center gap-2 text-14 font-semibold text-gray-12'>
          <Icon className='size-4 text-gray-10' name='lucide:eye' />
          {t`Preview`}
        </p>
        <p className='text-12 text-gray-11'>
          {t`First ${sampleCount} of ${rowCount} records. They are saved with the table.`}
        </p>
      </div>
      <div className='max-h-72 overflow-auto rounded-xl border border-gray-4 bg-surface'>
        <table className='w-full min-w-max text-12'>
          <thead className='sticky top-0 bg-gray-2 text-left text-gray-11'>
            <tr>
              {shown.map((column, index) => (
                <th
                  className='max-w-48 truncate px-3 py-2 font-medium'
                  key={`${column.key || 'new'}-${index}`}
                  title={column.label}
                >
                  {column.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr
                className='border-t border-gray-3 text-gray-12 transition-colors hover:bg-gray-2'
                key={rowIndex}
              >
                {shown.map((column, index) => {
                  const value = cell(column, row)
                  return (
                    <td
                      className={`max-w-48 truncate px-3 py-2 ${column.sourceField ? '' : 'text-gray-9'}`}
                      key={`${column.key || 'new'}-${index}`}
                      title={value}
                    >
                      {value}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
