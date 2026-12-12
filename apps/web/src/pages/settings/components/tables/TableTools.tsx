import type { Table as TanstackTable } from '@tanstack/react-table'
import { useLingui } from '@lingui/react/macro'
import type { RowSize } from '@/components/base/data-table/types'
import IconButton from '@/components/base/button/IconButton'
import TableColumns from '@/components/base/data-table/actions/TableColumns'
import TableExport from '@/components/base/data-table/actions/TableExport'
import TableRows from '@/components/base/data-table/actions/TableRows'
import TableSort from '@/components/base/data-table/actions/TableSort'
import cn from '@/utils/cn'

/** Compact Sort / Columns / Rows / Export / Refresh icons for a filter bar. */
export default function TableTools<TData>({
  exportName,
  isRefreshing,
  loadAllRows,
  refreshLabel,
  rowSize,
  table,
  onHistory,
  onRefresh,
  onRowSizeChange,
}: {
  exportName: string
  isRefreshing: boolean
  refreshLabel: string
  rowSize: RowSize
  table: TanstackTable<TData>
  loadAllRows?: () => Promise<unknown[]>
  onHistory?: () => void
  onRefresh: () => void
  onRowSizeChange: (rowSize: RowSize) => void
}) {
  const { t } = useLingui()
  return (
    <div className='flex items-center gap-2'>
      <TableSort table={table} iconOnly />
      <TableColumns table={table} iconOnly />
      <TableRows rowSize={rowSize} iconOnly onRowSizeChange={onRowSizeChange} />
      <TableExport
        fileName={exportName}
        loadAllRows={loadAllRows as (() => Promise<TData[]>) | undefined}
        table={table}
        iconOnly
      />
      {onHistory ? (
        <IconButton
          ariaLabel={t`History`}
          color='gray'
          icon='lucide:history'
          tooltip={t`History`}
          variant='outline'
          onClick={onHistory}
        />
      ) : null}
      <IconButton
        ariaLabel={t`Refresh`}
        color='gray'
        disabled={isRefreshing}
        icon='lucide:refresh-cw'
        iconClass={cn(isRefreshing && 'animate-spin')}
        tooltip={refreshLabel}
        variant='outline'
        onClick={onRefresh}
      />
    </div>
  )
}
