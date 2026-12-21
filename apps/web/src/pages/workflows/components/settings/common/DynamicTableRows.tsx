import { useLingui } from '@lingui/react/macro'
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import {
  type DataTableRow,
  type DataTableRowPage,
  deleteDataTableRows,
  getDataTable,
  listDataTableRows,
} from '@/api/v6/dataTables'
import Button from '@/components/base/button/Button'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import { DEFAULT_PAGE_SIZE } from '@/components/base/pagination/constants'
import Pagination from '@/components/base/pagination/Pagination'
import showToast from '@/components/base/toast/showToast'
import TableEntriesGrid, {
  type TableEntriesGridHandle,
} from '@/pages/settings/components/tables/TableEntriesGrid'
import {
  DATA_TABLES_KEY,
  isSyncedSource,
} from '@/pages/settings/components/tables/tableHelpers'
import { AgentLoading } from './AgentStates'

/** The rows of a Settings table, filled in right on the agent. Columns are changed in Settings. */
export default function DynamicTableRows({ tableId }: { tableId: string }) {
  const { t } = useLingui()
  const client = useQueryClient()
  const grid = useRef<TableEntriesGridHandle>(null)
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE)
  const [deleting, setDeleting] = useState<string[]>([])
  const [isDeleting, setIsDeleting] = useState(false)

  const table = useQuery({
    queryKey: [...DATA_TABLES_KEY, tableId],
    queryFn: () => getDataTable(tableId),
  })
  const rowsKey = [...DATA_TABLES_KEY, tableId, 'rows', 'agent', page, pageSize]
  const rows = useQuery({
    placeholderData: keepPreviousData,
    queryKey: rowsKey,
    // Newest last, so a row added at the end stays there.
    queryFn: () =>
      listDataTableRows(tableId, {
        page,
        pageSize,
        sortBy: '__created',
        sortDesc: false,
      }),
  })

  const model = table.data
  if (table.isError || rows.isError)
    return (
      <div className='flex flex-wrap items-center gap-2' role='alert'>
        <p className='text-12 text-red-10'>{t`The rows could not be loaded.`}</p>
        <Button
          icon='lucide:refresh-cw'
          label={t`Try again`}
          size='xs'
          variant='outline'
          onClick={() => {
            void table.refetch()
            void rows.refetch()
          }}
        />
      </div>
    )
  if (!model) return <AgentLoading label={t`Loading the table…`} />

  const total = rows.data?.total ?? 0
  const changeRows = (change: (items: DataTableRow[]) => DataTableRow[]) => {
    client.setQueryData<DataTableRowPage>(rowsKey, (current) => {
      if (!current) return current
      const items = change(current.items)
      return {
        ...current,
        items,
        total: current.total + items.length - current.items.length,
      }
    })
  }
  const addRow = () => {
    // A new row goes after the last one.
    const last = Math.max(1, Math.ceil(total / pageSize))
    if (page < last) setPage(last)
    grid.current?.addRow()
  }
  const remove = async () => {
    setIsDeleting(true)
    try {
      await deleteDataTableRows(tableId, deleting)
      await client.invalidateQueries({ queryKey: DATA_TABLES_KEY })
      setDeleting([])
    } catch (error) {
      showToast({
        message:
          error instanceof Error
            ? error.message
            : t`Could not delete the entries.`,
        variant: 'error',
      })
    } finally {
      setIsDeleting(false)
    }
  }
  const canAdd = model.permissions.canAdd && !isSyncedSource(model.source.type)

  return (
    <div className='space-y-2' data-testid='dynamic-table-rows'>
      <div className='flex max-h-96 flex-col'>
        <TableEntriesGrid
          isLoading={rows.isLoading}
          ref={grid}
          rows={rows.data?.items ?? []}
          rowSize='compact'
          visibleColumns={model.columns.map((column) => column.key)}
          // Columns are shared by every agent: they are changed in Settings.
          model={{
            ...model,
            permissions: { ...model.permissions, canManage: false },
          }}
          onColumnsChange={async () => false}
          onDelete={setDeleting}
          onRowAdded={(row, afterId) =>
            changeRows((items) => {
              const at = items.findIndex((item) => item.id === afterId)
              const next = [...items]
              next.splice(at < 0 ? next.length : at + 1, 0, row)
              return next
            })
          }
          onRowSaved={(row) =>
            changeRows((items) =>
              items.map((item) => (item.id === row.id ? row : item)),
            )
          }
        />
      </div>

      {total > pageSize ? (
        <Pagination
          itemLabel={t`Entries`}
          page={page}
          pageSize={pageSize}
          showPageNumbers={false}
          totalItems={total}
          onPageChange={setPage}
          onPageSizeChange={(size) => {
            setPageSize(size)
            setPage(1)
          }}
        />
      ) : null}

      <div className='flex flex-wrap items-center gap-2'>
        {canAdd && total > 0 ? (
          <Button
            color='gray'
            icon='lucide:plus'
            label={t`Add row`}
            size='xs'
            variant='outline'
            onClick={addRow}
          />
        ) : null}
        <p className='text-11 text-gray-9'>
          {t`A row is saved when you leave it, and every agent that uses this table sees it at once.`}{' '}
          <Link
            className='text-primary-11 underline'
            search={{ page: 'tables' }}
            to='/settings'
          >
            {t`Change columns in Settings`}
          </Link>
        </p>
      </div>

      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Delete`}
        description={t`The rows are removed for every agent that uses this table. This cannot be undone.`}
        isConfirming={isDeleting}
        opened={deleting.length > 0}
        title={t`Delete the selected rows?`}
        variant='danger'
        onCancel={() => setDeleting([])}
        onConfirm={() => void remove()}
      />
    </div>
  )
}
