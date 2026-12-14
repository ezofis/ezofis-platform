import type { RefObject } from 'react'
import {
  type Cell,
  flexRender,
  type Row,
  type Table as TanstackTable,
} from '@tanstack/react-table'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import { shouldAllowCellOverflow } from './TableEllipsis'

type Props<TData> = {
  loadMoreText: null | string
  maxHeight?: string | number
  scrollRef: RefObject<HTMLDivElement | null>
  table: TanstackTable<TData>
  onRowClick?: (row: Row<TData>) => void
  onScroll?: () => void
}

/** Select boxes, action menus and pictures stand on their own, without a column name. */
const hasNoLabel = <TData,>(cell: Cell<TData, unknown>) => {
  const id = cell.column.id.toLowerCase()
  return (
    shouldAllowCellOverflow(id) || id.endsWith('avatar') || id.endsWith('icon')
  )
}

/** The phone form of DataTable: one card per row, using the same cells as the table. */
export default function TableCards<TData>({
  loadMoreText,
  maxHeight,
  scrollRef,
  table,
  onRowClick,
  onScroll,
}: Props<TData>) {
  const headers = table.getFlatHeaders()

  const renderLabel = (cell: Cell<TData, unknown>) => {
    const header = headers.find((h) => h.column.id === cell.column.id)
    if (!header || hasNoLabel(cell)) return null
    return flexRender(cell.column.columnDef.header, header.getContext())
  }

  // "Select all" lives in the header cell, which cards do not have.
  const selectHeader = headers.find((h) =>
    ['__select', 'select', 'selection'].includes(h.column.id.toLowerCase()),
  )

  return (
    <div
      className='ez-scrollbar flex min-h-0 w-full flex-1 flex-col gap-3 overflow-y-auto bg-gray-2 p-3'
      ref={scrollRef}
      style={maxHeight ? { maxHeight } : undefined}
      onScroll={onScroll}
    >
      {selectHeader && (
        <div className='shrink-0 px-1'>
          {flexRender(
            selectHeader.column.columnDef.header,
            selectHeader.getContext(),
          )}
        </div>
      )}

      {table.getRowModel().rows.map((row) => {
        const original = row.original as {
          group?: string
          rowType?: string
          type?: string
        }
        if (original?.rowType === 'group' || original?.type === 'group') {
          return (
            <button
              className='flex w-full shrink-0 items-center gap-2 px-1 py-1 text-left font-semibold text-gray-13'
              key={row.id}
              type='button'
              onClick={() => row.toggleExpanded()}
            >
              <Icon
                name='tabler:chevron-right'
                className={cn(
                  'size-4 shrink-0 transition-transform',
                  row.getIsExpanded() && 'rotate-90',
                )}
              />
              <span className='truncate'>{original.group || 'No Group'}</span>
            </button>
          )
        }

        return (
          <div
            key={row.id}
            className={cn(
              'flex shrink-0 flex-col gap-1.5 rounded-xl border border-gray-3 bg-surface p-3 text-13 shadow-xs',
              onRowClick && 'cursor-pointer active:bg-gray-1',
            )}
            onClick={onRowClick ? () => onRowClick(row) : undefined}
          >
            {row.getVisibleCells().map((cell) => {
              const label = renderLabel(cell)
              const value = flexRender(
                cell.column.columnDef.cell,
                cell.getContext(),
              )

              return label ? (
                <div
                  className='grid grid-cols-[6.5rem_minmax(0,1fr)] items-center gap-2'
                  key={cell.id}
                >
                  <span className='truncate text-12 text-gray-10'>{label}</span>
                  <div className='min-w-0 break-words'>{value}</div>
                </div>
              ) : (
                <div className='min-w-0' key={cell.id}>
                  {value}
                </div>
              )
            })}
          </div>
        )
      })}

      {loadMoreText && (
        <div className='shrink-0 py-2 text-center text-13 font-semibold text-gray-10'>
          {loadMoreText}
        </div>
      )}
    </div>
  )
}
