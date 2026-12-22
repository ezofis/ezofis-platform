import type { Table as TanstackTable } from '@tanstack/react-table'
import { useLingui } from '@lingui/react/macro'
import IconButton from '@/components/base/button/IconButton'
import TableColumns from '@/components/base/data-table/actions/TableColumns'
import TableExport, {
  type ExportSheet,
} from '@/components/base/data-table/actions/TableExport'
import TableSort from '@/components/base/data-table/actions/TableSort'
import cn from '@/utils/cn'

/** Compact Sort / Columns / Export / Refresh icons for a filter bar. */
export default function TableTools<TData>({
  exportName,
  extraSheets,
  isRefreshing,
  loadAllRows,
  refreshLabel,
  simple = false,
  table,
  onHistory,
  onRefresh,
}: {
  exportName: string
  isRefreshing: boolean
  refreshLabel: string
  /** Only Refresh and Export (in that order): no Sort or Columns buttons. */
  simple?: boolean
  table: TanstackTable<TData>
  extraSheets?: (records: unknown[]) => ExportSheet[]
  loadAllRows?: () => Promise<unknown[]>
  onHistory?: () => void
  onRefresh: () => void
}) {
  const { t } = useLingui()
  const refreshButton = (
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
  )
  return (
    <div className='flex items-center gap-2'>
      {simple ? refreshButton : null}
      {simple ? null : (
        <>
          <TableSort table={table} iconOnly />
          <TableColumns table={table} iconOnly />
        </>
      )}
      <TableExport
        extraSheets={extraSheets as (records: TData[]) => ExportSheet[]}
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
      {simple ? null : refreshButton}
    </div>
  )
}
