import { useLingui } from '@lingui/react/macro'
import type { DataTableColumn, DataTableColumnType } from '@/api/v6/dataTables'
import type { Option } from '@/types/option'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputSelect from '@/components/base/inputs/InputSelect'
import InputText from '@/components/base/inputs/InputText'
import { COLUMN_TYPE_OPTIONS, humanize } from './tableHelpers'

const innerColumn = (
  label = '',
  sourceField: null | string = null,
): DataTableColumn => ({
  key: '',
  label,
  required: false,
  sourceField,
  type: 'TEXT',
})

/**
 * The inner columns of a Table-type column, shown under its row in the
 * Columns step: each nested row (e.g. a bill line) gets these columns, read
 * from the fields of the nested record.
 */
export default function TableInnerColumns({
  column,
  locked = false,
  subFields,
  synced,
  onChange,
}: {
  column: DataTableColumn
  /** Shown only: no adding, editing or removing. */
  locked?: boolean
  /** Fields of the nested records, when the source field is a list. */
  subFields: null | string[]
  synced: boolean
  onChange: (columns: DataTableColumn[]) => void
}) {
  const { i18n, t } = useLingui()
  const inner = column.columns || []
  const parentLabel = column.label || t`this table`
  const typeOptions: Option[] = COLUMN_TYPE_OPTIONS.filter(
    (item) => item.id !== 'TABLE',
  ).map((item) => ({ id: item.id, name: i18n._(item.label) }))
  const fieldOptions: Option[] = (subFields || []).map((field) => ({
    id: field,
    name: field,
  }))
  const unused = (subFields || []).filter(
    (field) => !inner.some((item) => item.sourceField === field),
  )
  const unusedCount = unused.length
  const notAList = synced && Boolean(column.sourceField) && !subFields?.length
  const grid = synced
    ? 'md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,0.9fr)_32px]'
    : 'md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_32px]'

  const update = (index: number, patch: Partial<DataTableColumn>) =>
    onChange(
      inner.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    )

  return (
    <div className='animate-in fade-in slide-in-from-top-1 ml-2 rounded-lg border border-primary-4 bg-primary-2 p-3'>
      <div className='mb-2 flex flex-wrap items-center justify-between gap-2'>
        <p className='flex items-center gap-1.5 text-12 font-semibold text-primary-11'>
          <Icon className='size-4' name='lucide:table-2' />
          {t`Columns inside ${parentLabel}`}
        </p>
        <div className='flex items-center gap-1'>
          {synced && unusedCount ? (
            <Button
              color='gray'
              icon='lucide:list-plus'
              label={t`Add all ${unusedCount} fields`}
              size='sm'
              variant='ghost'
              onClick={() =>
                onChange([
                  ...inner,
                  ...unused.map((field) => innerColumn(humanize(field), field)),
                ])
              }
            />
          ) : null}
          {locked ? null : (
            <Button
              color='gray'
              icon='lucide:plus'
              label={t`Add column`}
              size='sm'
              variant='ghost'
              onClick={() => onChange([...inner, innerColumn()])}
            />
          )}
        </div>
      </div>

      {notAList ? (
        <p className='bg-amber-3 text-amber-11 mb-2 flex items-start gap-1.5 rounded-md px-2 py-1.5 text-12'>
          <Icon
            className='mt-0.5 size-3.5 shrink-0'
            name='lucide:triangle-alert'
          />
          {t`This source field isn't a list of records, so the table will stay empty. Pick a list field (e.g. Line) or click Reload fields.`}
        </p>
      ) : null}

      {inner.length ? (
        <div className='flex flex-col gap-2'>
          {inner.map((item, index) => (
            <div
              className={`grid items-center gap-2 ${grid}`}
              key={`${item.key || 'new'}-${index}`}
            >
              <InputText
                disabled={locked}
                placeholder={t`Column name`}
                value={item.label}
                onChange={(value) => update(index, { label: value })}
              />
              {synced ? (
                <InputSelect
                  options={fieldOptions}
                  placeholder={t`Not mapped`}
                  clearable
                  searchable
                  value={
                    fieldOptions.find(
                      (option) => option.id === item.sourceField,
                    ) ||
                    (item.sourceField
                      ? { id: item.sourceField, name: item.sourceField }
                      : null)
                  }
                  onChange={(option) =>
                    update(index, {
                      label:
                        item.label ||
                        (option ? humanize(String(option.id)) : ''),
                      sourceField: option ? String(option.id) : null,
                    })
                  }
                />
              ) : null}
              <InputSelect
                disabled={locked}
                options={typeOptions}
                value={
                  typeOptions.find((option) => option.id === item.type) || null
                }
                onChange={(option) =>
                  update(index, {
                    type: (option?.id as DataTableColumnType) || 'TEXT',
                  })
                }
              />
              {locked ? null : (
                <IconButton
                  ariaLabel={t`Remove column`}
                  color='red'
                  icon='lucide:x'
                  size='sm'
                  variant='ghost'
                  onClick={() => onChange(inner.filter((_, i) => i !== index))}
                />
              )}
            </div>
          ))}
          {locked || inner.length < 4 ? null : (
            <button
              className='flex w-full items-center justify-center gap-1.5 rounded-md border border-dashed border-primary-5 py-1.5 text-12 font-medium text-primary-11 transition-colors hover:bg-primary-3 focus-visible:bg-primary-3 focus-visible:outline-none active:bg-primary-4'
              type='button'
              onClick={() => onChange([...inner, innerColumn()])}
            >
              <Icon className='size-3.5' name='lucide:plus' />
              {t`Add column to ${parentLabel}`}
            </button>
          )}
        </div>
      ) : (
        <p className='text-12 text-gray-11'>
          {synced
            ? t`No inner columns yet: every field of the nested rows is kept. Add columns to choose and name them.`
            : t`Add the columns each nested row should have, e.g. Item, Quantity, Amount.`}
        </p>
      )}
    </div>
  )
}
