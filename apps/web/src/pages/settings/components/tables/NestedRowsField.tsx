import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { DataTableColumn, DataTableNestedRows } from '@/api/v6/dataTables'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import InputText from '@/components/base/inputs/InputText'
import cn from '@/utils/cn'

/**
 * A TABLE column's value in the row form: a small grid of the rows held inside
 * the row (e.g. a bill's lines). Read-only for synced tables; otherwise rows and
 * fields can be added, edited and removed.
 */
export default function NestedRowsField({
  columns,
  label,
  readOnly,
  required,
  rows,
  tall = false,
  onChange,
}: {
  /** The Table column's inner columns; without them the rows' own fields are shown. */
  columns?: DataTableColumn[] | null
  label: string
  readOnly: boolean
  required: boolean
  rows: DataTableNestedRows
  /** Taller grid, for the popup on the rows page. */
  tall?: boolean
  onChange: (rows: DataTableNestedRows) => void
}) {
  const { t } = useLingui()
  const [newField, setNewField] = useState('')
  const fixed = Boolean(columns?.length)
  const fields = fixed
    ? (columns || []).map((column) => column.key)
    : Array.from(new Set(rows.flatMap((row) => Object.keys(row))))
  const headerOf = (field: string) =>
    columns?.find((column) => column.key === field)?.label || field
  const text = (value: unknown) =>
    value === null || value === undefined ? '' : String(value)
  const rowCount = rows.length

  const setCell = (index: number, field: string, value: string) =>
    onChange(
      rows.map((row, i) => (i === index ? { ...row, [field]: value } : row)),
    )
  const addField = () => {
    const name = newField.trim()
    if (!name || fields.includes(name)) return
    onChange(
      rows.length
        ? rows.map((row) => ({ ...row, [name]: row[name] ?? '' }))
        : [{ [name]: '' }],
    )
    setNewField('')
  }

  return (
    <div className='col-span-full flex flex-col gap-2'>
      <div className='flex items-center justify-between'>
        <p className='text-13 font-medium text-gray-12'>
          {label}
          {required ? <span className='text-red-11'> *</span> : null}
        </p>
        <p className='text-12 text-gray-11'>
          {rowCount === 1 ? t`1 row` : t`${rowCount} rows`}
        </p>
      </div>

      {fields.length ? (
        <div
          className={cn(
            'overflow-auto rounded-lg border border-gray-4',
            tall ? 'max-h-[60vh]' : 'max-h-72',
          )}
        >
          <table className='w-full min-w-max text-12'>
            <thead className='sticky top-0 bg-gray-2 text-left text-gray-11'>
              <tr>
                {fields.map((field) => (
                  <th
                    className='max-w-56 truncate px-3 py-2 font-medium'
                    key={field}
                    title={headerOf(field)}
                  >
                    {headerOf(field)}
                  </th>
                ))}
                {readOnly ? null : <th className='w-10' />}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => (
                <tr className='border-t border-gray-3' key={index}>
                  {fields.map((field) => (
                    <td className='px-2 py-1 text-gray-12' key={field}>
                      {readOnly ? (
                        <span
                          className='block max-w-56 truncate px-1'
                          title={text(row[field])}
                        >
                          {text(row[field]) || '-'}
                        </span>
                      ) : (
                        <InputText
                          value={text(row[field])}
                          onChange={(value) => setCell(index, field, value)}
                        />
                      )}
                    </td>
                  ))}
                  {readOnly ? null : (
                    <td className='px-1'>
                      <IconButton
                        ariaLabel={t`Remove row`}
                        color='red'
                        icon='lucide:trash-2'
                        size='sm'
                        variant='ghost'
                        onClick={() =>
                          onChange(rows.filter((_, i) => i !== index))
                        }
                      />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className='rounded-lg border border-dashed border-gray-5 p-3 text-center text-12 text-gray-11'>
          {readOnly
            ? t`No rows.`
            : t`Add a field (e.g. Item, Quantity, Amount), then add rows.`}
        </p>
      )}

      {readOnly ? null : (
        <div className='flex flex-wrap items-center gap-2'>
          <Button
            color='gray'
            disabled={!fields.length}
            icon='lucide:plus'
            label={t`Add row`}
            size='sm'
            variant='outline'
            onClick={() =>
              onChange([
                ...rows,
                Object.fromEntries(fields.map((field) => [field, ''])),
              ])
            }
          />
          {fixed ? null : (
            <>
              <div className='w-48'>
                <InputText
                  placeholder={t`New field name`}
                  value={newField}
                  onChange={setNewField}
                />
              </div>
              <Button
                color='gray'
                icon='lucide:columns-3'
                label={t`Add field`}
                size='sm'
                variant='ghost'
                onClick={addField}
              />
            </>
          )}
        </div>
      )}
    </div>
  )
}
