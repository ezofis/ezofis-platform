import { type CellContext, createColumnHelper } from '@tanstack/react-table'
import IconButton from '@/components/base/button/IconButton'
import InputCheckbox from '@/components/base/inputs/InputCheckbox'
import type { Column, Row } from '../types'

const columnHelper = createColumnHelper<Row>()

const renderCell = (column: Column, info: CellContext<Row, unknown>) => {
  const value = info.getValue()
  const isGroupRow =
    info.row.original.rowType === 'group' || info.row.original.type === 'group'

  if (isGroupRow) return ''

  if (!isGroupRow && column.renderCell) {
    return (column.renderCell as any)(info.row.original, info.row.index)
  }

  return String(value)
}

export default function transformColumns(
  columns: Column[],
  enableRowSelection?: boolean,
) {
  const transformedColumns = columns.map((column) => {
    const isActionsColumn = column.id === 'actions'
    const config = {
      enableGrouping: column.enableGrouping ?? false,
      enableHiding: column.enableHiding ?? true,
      enablePinning: column.enablePinning ?? true,
      enableResizing: column.enableResizing ?? !isActionsColumn,
      enableSorting: column.enableSorting ?? true,
      header: column.hideHeader ? '' : column.label,
      id: column.id,
      meta: {
        className: column.className ?? '',
        exportValue: column.exportValue,
        label: column.label,
        showMenu: column.showMenu ?? true,
      },
      minSize: column.minSize ?? column.size,
      size: column.size,
      cell: (info: CellContext<Row, unknown>) => renderCell(column, info),
    }

    return column.isDisplayColumn
      ? columnHelper.display({
          ...config,
          enableGrouping: false,
          enableSorting: false,
        })
      : columnHelper.accessor(column.id, { ...config })
  })

  const groupColumn = columnHelper.display({
    enableGrouping: false,
    enableHiding: false,
    enablePinning: false,
    enableResizing: true,
    enableSorting: false,
    id: 'group',
    meta: {
      className: 'px-2',
      label: 'Group',
      showMenu: true,
      // Only groups rows on screen; it holds no data of its own.
      skipExport: true,
    },
    size: 200,
    cell: ({ row }) => {
      const isGroupRow =
        row.original.rowType === 'group' || row.original.type === 'group'

      if (isGroupRow) {
        return (
          <div
            className='flex items-center gap-1'
            style={{ paddingLeft: `${row.depth * 20}px` }}
          >
            <IconButton
              className='size-6'
              color='gray'
              disabled={!row.getCanExpand()}
              variant='ghost'
              icon={
                row.getIsExpanded()
                  ? 'lucide:chevron-down'
                  : 'lucide:chevron-right'
              }
              onClick={() => row.toggleExpanded()}
            />
            <span className='font-medium'>
              {(() => {
                const raw = row.original.group
                if (!raw) return 'No Group'
                const str = String(raw).trim()
                if (/^root(\s*\(|\b)/i.test(str)) {
                  return str.replace(/^root/i, 'No Group')
                }
                return str
              })()}
            </span>
          </div>
        )
      }

      return ''
    },
    header: () => <div className='flex-1 px-2.5'>Group</div>,
  })

  const selectColumn = columnHelper.display({
    enableGrouping: false,
    enableHiding: false,
    enablePinning: false,
    enableResizing: false,
    enableSorting: false,
    id: 'select',
    meta: {
      // The table pads its first cell (first:pl-6), which pushed the
      // checkbox out of this narrow column; keep it small here.
      className: 'px-3 py-1 first:pl-3',
      label: '',
      showMenu: false,
    },
    size: 44,
    cell: ({ row }) => {
      const isGroup =
        row.original.rowType === 'group' || row.original.type === 'group'

      const checked = isGroup
        ? row.getIsSomeSelected() || row.getIsAllSubRowsSelected()
        : row.getIsSelected()
      const indeterminate = isGroup ? row.getIsSomeSelected() : false

      return (
        <div className='flex items-center justify-center'>
          <InputCheckbox
            checked={checked}
            indeterminate={indeterminate}
            onChange={row.getToggleSelectedHandler()}
          />
        </div>
      )
    },
    header: ({ table }) => (
      <div className='flex items-center justify-center'>
        <InputCheckbox
          indeterminate={table.getIsSomePageRowsSelected()}
          checked={
            table.getIsAllPageRowsSelected() ||
            table.getIsSomePageRowsSelected()
          }
          onChange={table.toggleAllPageRowsSelected}
        />
      </div>
    ),
  })

  if (enableRowSelection) {
    return [selectColumn, groupColumn, ...transformedColumns]
  }

  return [groupColumn, ...transformedColumns]
}
