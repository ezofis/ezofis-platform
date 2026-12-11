import { plural } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { useEffect, useRef, useState } from 'react'
import type { DataTableColumnType } from '@/api/v6/dataTables'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import InputText from '@/components/base/inputs/InputText'
import Popover from '@/components/base/Popover'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import cn from '@/utils/cn'
import {
  type ChatColumn,
  type ChatTable,
  columnFromField,
  columnTypeIcon,
  columnTypeLabel,
  newChatColumn,
  newId,
} from './tableChat'
import { COLUMN_TYPE_OPTIONS, humanize } from './tableHelpers'
import TableInnerColumns from './TableInnerColumns'

const INPUT_TYPES: Partial<Record<DataTableColumnType, string>> = {
  DATE: 'date',
  EMAIL: 'email',
  PHONE: 'tel',
  URL: 'url',
}

/** The table being made in the New Table chat: click a heading to change the column, a cell to fill it in. */
export default function TableChatGrid({
  busy,
  disabled,
  showErrors,
  table,
  onChange,
  onSampleRows,
}: {
  /** The AI is working on the table. */
  busy: boolean
  disabled: boolean
  showErrors: boolean
  table: ChatTable
  onChange: (patch: Partial<ChatTable>) => void
  onSampleRows: () => void
}) {
  const { i18n, t } = useLingui()
  const [openId, setOpenId] = useState<null | string>(null)
  // Headings are dragged by their handle; the column menu moves them too.
  const [dragId, setDragId] = useState<null | string>(null)
  const [overId, setOverId] = useState<null | string>(null)
  const endDrag = () => {
    setDragId(null)
    setOverId(null)
  }
  const headingTitle = (column: ChatColumn) =>
    [
      column.label,
      i18n._(columnTypeLabel(column.type)),
      table.source && !column.sourceField ? t`Filled by hand` : '',
    ]
      .filter(Boolean)
      .join(' · ')
  const boxRef = useRef<HTMLDivElement>(null)
  const { columns, rows } = table
  // Rows that come from a file or a connection are only shown here.
  const preview = table.source?.preview ?? table.file
  const [isPickingFields, setIsPickingFields] = useState(false)

  // A new column is added at the end: bring it into view.
  const columnCount = columns.length
  const lastCount = useRef(columnCount)
  useEffect(() => {
    if (columnCount > lastCount.current && lastCount.current > 0)
      boxRef.current?.scrollTo({
        behavior: 'smooth',
        left: boxRef.current.scrollWidth,
      })
    lastCount.current = columnCount
  }, [columnCount])

  const updateColumn = (id: string, patch: Partial<ChatColumn>) =>
    onChange({
      columns: columns.map((column) =>
        column.id === id ? { ...column, ...patch } : column,
      ),
    })
  const moveColumn = (index: number, by: number) => {
    const next = [...columns]
    const [moved] = next.splice(index, 1)
    next.splice(index + by, 0, moved)
    onChange({ columns: next })
  }
  const addColumn = () => {
    const column = newChatColumn()
    onChange({ columns: [...columns, column] })
    setOpenId(column.id)
  }
  const setCell = (rowId: string, columnId: string, value: string) =>
    onChange({
      rows: rows.map((row) =>
        row.id === rowId
          ? { ...row, values: { ...row.values, [columnId]: value } }
          : row,
      ),
    })
  const cellClass =
    'h-11 min-w-52 border-r border-b border-gray-3 text-13 leading-5 text-gray-12'

  const rowCount = preview ? preview.rowCount : rows.length
  const addRow = () =>
    onChange({
      // A row typed by hand is meant to be kept.
      keepRows: rows.length ? table.keepRows : true,
      rows: [...rows, { id: newId(), values: {} }],
    })

  return (
    <div className='mx-6 mb-5 flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-gray-4 bg-surface shadow-sm'>
      <div className='flex shrink-0 items-center justify-between gap-3 border-b border-gray-4 py-2.5 pr-3 pl-4'>
        <p className='truncate text-13 leading-5 text-gray-11'>
          {t`${plural(columnCount, { other: '# columns', one: '# column' })} · ${plural(rowCount, { other: '# rows', one: '# row' })}`}
        </p>
        <div className='flex shrink-0 items-center gap-2'>
          {table.source ? (
            <Popover
              opened={isPickingFields}
              position='bottom-end'
              width={320}
              target={
                <Button
                  color='gray'
                  disabled={disabled}
                  icon='lucide:list-checks'
                  label={t`Choose fields`}
                  size='sm'
                  variant='ghost'
                  onClick={() => setIsPickingFields(!isPickingFields)}
                />
              }
              onChange={setIsPickingFields}
            >
              <div className='flex max-h-80 flex-col gap-2 overflow-y-auto p-3'>
                {table.source.preview.fields.map((field) => (
                  <InputCheckbox
                    key={field.name}
                    label={humanize(field.name)}
                    checked={columns.some(
                      (column) => column.sourceField === field.name,
                    )}
                    onChange={(checked) =>
                      onChange({
                        columns: checked
                          ? [...columns, columnFromField(field)]
                          : columns.filter(
                              (column) => column.sourceField !== field.name,
                            ),
                      })
                    }
                  />
                ))}
              </div>
            </Popover>
          ) : null}
          <Button
            disabled={disabled}
            icon='lucide:plus'
            label={t`Add column`}
            size='sm'
            variant='subtle'
            onClick={addColumn}
          />
        </div>
      </div>
      <div className='min-h-0 flex-1 overflow-auto' ref={boxRef}>
        <table className='min-w-full border-separate border-spacing-0'>
          <thead>
            <tr>
              <th className='sticky top-0 z-10 w-11 min-w-11 border-r border-b border-gray-3 bg-gray-2' />
              {columns.map((column, index) => (
                <th
                  key={column.id}
                  className={cn(
                    'sticky top-0 z-10 border-r border-b border-gray-4 bg-gray-2 p-0 text-left transition-colors',
                    showErrors && !column.label.trim() && 'bg-red-3',
                    dragId === column.id && 'opacity-50',
                    overId === column.id &&
                      dragId !== column.id &&
                      'bg-primary-3 shadow-[inset_2px_0_0_var(--primary-9)]',
                  )}
                  onDragOver={(event) => {
                    if (!dragId) return
                    event.preventDefault()
                    setOverId(column.id)
                  }}
                  onDrop={(event) => {
                    if (!dragId) return
                    event.preventDefault()
                    const from = columns.findIndex((item) => item.id === dragId)
                    if (from >= 0 && from !== index)
                      moveColumn(from, index - from)
                    endDrag()
                  }}
                >
                  <div className='group/head flex h-11 w-52 items-center'>
                    <Popover
                      opened={openId === column.id}
                      position='bottom-start'
                      width={column.type === 'TABLE' ? 440 : 300}
                      target={
                        <button
                          aria-expanded={openId === column.id}
                          aria-label={column.label || t`No name`}
                          className='flex h-11 w-44 items-center gap-2.5 pr-1 pl-4 text-13 leading-5 font-semibold text-gray-12 transition-colors hover:text-primary-11 disabled:cursor-default'
                          disabled={disabled}
                          title={headingTitle(column)}
                          type='button'
                          onClick={() =>
                            setOpenId(openId === column.id ? null : column.id)
                          }
                        >
                          <Icon
                            className='size-4 shrink-0 text-primary-11'
                            name={columnTypeIcon(column.type)}
                          />
                          <span className='min-w-0 flex-1 truncate text-left'>
                            {column.label || (
                              <span className='font-normal text-gray-10'>
                                {t`No name`}
                              </span>
                            )}
                          </span>
                        </button>
                      }
                      onChange={(opened) => {
                        if (!opened) setOpenId(null)
                      }}
                    >
                      {openId === column.id ? (
                        <ColumnMenu
                          column={column}
                          index={index}
                          isLast={index === columnCount - 1}
                          onChange={(patch) => updateColumn(column.id, patch)}
                          onClose={() => setOpenId(null)}
                          onMove={(by) => moveColumn(index, by)}
                          onRemove={() => {
                            setOpenId(null)
                            onChange({
                              columns: columns.filter(
                                (item) => item.id !== column.id,
                              ),
                            })
                          }}
                        />
                      ) : null}
                    </Popover>
                    <span
                      draggable={!disabled}
                      title={t`Drag to move`}
                      aria-hidden
                      className={cn(
                        'flex h-11 w-8 items-center justify-center text-gray-8 transition-colors group-hover/head:text-gray-11',
                        disabled
                          ? 'invisible'
                          : 'cursor-grab active:cursor-grabbing',
                      )}
                      onDragEnd={endDrag}
                      onDragStart={(event) => {
                        event.dataTransfer.effectAllowed = 'move'
                        event.dataTransfer.setData('text/plain', column.label)
                        setOpenId(null)
                        setDragId(column.id)
                      }}
                    >
                      <Icon className='size-4' name='lucide:grip-vertical' />
                    </span>
                  </div>
                </th>
              ))}
              <th className='sticky top-0 z-10 w-full border-b border-gray-3 bg-gray-2' />
            </tr>
          </thead>
          <tbody>
            {preview
              ? (preview.sampleRows || []).map((row, rowIndex) => (
                  <tr key={rowIndex}>
                    <td className='border-r border-b border-gray-3 text-center text-12 text-gray-10'>
                      {rowIndex + 1}
                    </td>
                    {columns.map((column) => (
                      <td
                        className={cn(cellClass, 'max-w-52 truncate px-4')}
                        key={column.id}
                      >
                        {column.sourceField
                          ? (row[column.sourceField] ?? '')
                          : ''}
                      </td>
                    ))}
                    <td className='border-b border-gray-3' />
                  </tr>
                ))
              : rows.map((row, rowIndex) => (
                  <tr
                    className='group transition-colors hover:bg-gray-1'
                    key={row.id}
                  >
                    <td className='border-r border-b border-gray-3 text-center text-12 text-gray-10'>
                      {rowIndex + 1}
                    </td>
                    {columns.map((column) => {
                      const value = row.values[column.id] || ''
                      const number = rowIndex + 1
                      const columnLabel = column.label
                      const label = t`${columnLabel} row ${number}`
                      return (
                        <td className={cellClass} key={column.id}>
                          {column.type === 'TABLE' ? (
                            <span
                              className='px-3 text-12 text-gray-10'
                              title={t`Fill this in after the table is created.`}
                            >
                              {t`List`}
                            </span>
                          ) : column.type === 'BOOLEAN' ? (
                            <div className='flex justify-center'>
                              <input
                                aria-label={label}
                                checked={/^(yes|true)$/i.test(value)}
                                className='size-4 accent-primary-9'
                                disabled={disabled}
                                type='checkbox'
                                onChange={(event) =>
                                  setCell(
                                    row.id,
                                    column.id,
                                    event.target.checked ? 'Yes' : 'No',
                                  )
                                }
                              />
                            </div>
                          ) : (
                            <input
                              aria-label={label}
                              disabled={disabled}
                              type={INPUT_TYPES[column.type] || 'text'}
                              value={value}
                              className={cn(
                                'h-full w-full bg-transparent px-4 outline-none focus:bg-primary-2',
                                (column.type === 'NUMBER' ||
                                  column.type === 'CURRENCY') &&
                                  'text-right tabular-nums',
                              )}
                              inputMode={
                                column.type === 'NUMBER' ||
                                column.type === 'CURRENCY'
                                  ? 'decimal'
                                  : undefined
                              }
                              onChange={(event) =>
                                setCell(row.id, column.id, event.target.value)
                              }
                            />
                          )}
                        </td>
                      )
                    })}
                    <td className='border-b border-gray-3 px-2'>
                      <IconButton
                        ariaLabel={t`Remove row`}
                        className='opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                        color='red'
                        disabled={disabled}
                        icon='lucide:x'
                        size='xs'
                        variant='ghost'
                        onClick={() =>
                          onChange({
                            rows: rows.filter((item) => item.id !== row.id),
                          })
                        }
                      />
                    </td>
                  </tr>
                ))}
          </tbody>
        </table>
        {busy && !columnCount ? (
          <div className='animate-pulse p-4' aria-hidden>
            {[85, 60, 75, 50, 70].map((width) => (
              <div
                className='flex h-10 items-center gap-6 border-b border-gray-3 last:border-b-0'
                key={width}
              >
                {[0, 15, 5, 20].map((less) => (
                  <span className='flex-1' key={less}>
                    <span
                      className='block h-2.5 rounded-full bg-gray-4'
                      style={{ width: `${width - less}%` }}
                    />
                  </span>
                ))}
              </div>
            ))}
          </div>
        ) : !preview && !rows.length ? (
          <div className='sticky left-0 flex flex-col items-center px-6 py-14 text-center'>
            <span className='flex size-11 items-center justify-center rounded-xl bg-primary-3'>
              <Icon
                className='size-5 text-primary-11'
                name={columnCount ? 'lucide:rows-3' : 'lucide:columns-3'}
              />
            </span>
            <p className='mt-4 text-15 leading-6 font-semibold text-gray-12'>
              {columnCount ? t`Your columns are ready` : t`No columns yet`}
            </p>
            <p className='mt-1 max-w-sm text-13 leading-5 text-gray-11'>
              {columnCount
                ? t`Click a column heading to change it. Rows are optional: you can add them now or later.`
                : t`Describe your table in the chat, or add a column yourself.`}
            </p>
            {columnCount ? (
              <div className='mt-5 flex flex-wrap justify-center gap-3'>
                <Button
                  color='gray'
                  disabled={disabled}
                  icon='lucide:plus'
                  label={t`Add row`}
                  variant='outline'
                  onClick={addRow}
                />
                <Button
                  disabled={disabled}
                  label={t`Fill with sample rows`}
                  leftSection={<AiBrandIcon alt='' className='ml-1 size-4' />}
                  variant='subtle'
                  onClick={onSampleRows}
                />
              </div>
            ) : null}
          </div>
        ) : !preview ? (
          <div className='sticky left-0 w-fit p-2'>
            <Button
              disabled={disabled}
              icon='lucide:plus'
              label={t`Add row`}
              size='sm'
              variant='ghost'
              onClick={addRow}
            />
          </div>
        ) : null}
      </div>
    </div>
  )
}

function ColumnMenu({
  column,
  index,
  isLast,
  onChange,
  onClose,
  onMove,
  onRemove,
}: {
  column: ChatColumn
  index: number
  isLast: boolean
  onChange: (patch: Partial<ChatColumn>) => void
  onClose: () => void
  onMove: (by: number) => void
  onRemove: () => void
}) {
  const { i18n, t } = useLingui()
  return (
    <div className='flex flex-col gap-3 p-3'>
      <InputText
        label={t`Column name`}
        placeholder={t`e.g. PO Number`}
        value={column.label}
        autoFocus
        onChange={(label) => onChange({ label })}
        onKeyDown={(event: React.KeyboardEvent) => {
          if (event.key === 'Enter') onClose()
        }}
      />
      <div>
        <p className='mb-1 text-13 font-medium text-gray-12'>{t`Type`}</p>
        <div className='grid grid-cols-2 gap-0.5'>
          {COLUMN_TYPE_OPTIONS.map((option) => (
            <button
              aria-pressed={option.id === column.type}
              key={option.id}
              type='button'
              className={cn(
                'flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-13 text-gray-12 transition-colors hover:bg-gray-3',
                option.id === column.type && 'bg-primary-3 font-medium',
              )}
              onClick={() => onChange({ type: option.id })}
            >
              <Icon className='size-4 text-primary-11' name={option.icon} />
              {i18n._(option.label)}
            </button>
          ))}
        </div>
      </div>
      {column.type === 'TABLE' ? (
        <div className='max-h-60 overflow-y-auto'>
          <TableInnerColumns
            column={column}
            subFields={null}
            synced={false}
            onChange={(inner) => onChange({ columns: inner })}
          />
        </div>
      ) : null}
      <div className='-mx-1 flex items-center border-t border-gray-3 pt-2'>
        <Button
          color='gray'
          disabled={index === 0}
          label={t`Move left`}
          size='sm'
          variant='ghost'
          onClick={() => onMove(-1)}
        />
        <Button
          color='gray'
          disabled={isLast}
          label={t`Move right`}
          size='sm'
          variant='ghost'
          onClick={() => onMove(1)}
        />
        <Button
          className='ml-auto'
          color='red'
          label={t`Remove`}
          size='sm'
          variant='ghost'
          onClick={onRemove}
        />
      </div>
    </div>
  )
}
