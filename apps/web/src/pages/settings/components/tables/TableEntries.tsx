import { useLingui } from '@lingui/react/macro'
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { AnimatePresence } from 'motion/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { Column } from '@/components/base/data-table/types'
import {
  type DataTableColumn,
  type DataTableRow,
  type DataTableRowPage,
  type DataTableRowValue,
  deleteDataTableRows,
  getDataTable,
  getDataTableJob,
  listDataTableRows,
  syncDataTable,
  updateDataTable,
} from '@/api/v6/dataTables'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import useDataTable from '@/components/base/data-table/hooks/useDataTable'
import useDataTableState from '@/components/base/data-table/hooks/useDataTableState'
import Icon from '@/components/base/icon/Icon'
import { DEFAULT_PAGE_SIZE } from '@/components/base/pagination/constants'
import Pagination from '@/components/base/pagination/Pagination'
import showToast from '@/components/base/toast/showToast'
import { AnimateFadeIn } from '@/components/common/animations'
import CustomFilter, {
  type ActionButtonDef,
  type FilterDefinition,
  type FilterGroup,
} from '@/components/common/CustomFilter'
import authUserStore from '@/stores/authUserStore'
import useLeaveGuardStore, { useLeaveGuard } from '@/stores/useLeaveGuardStore'
import cn from '@/utils/cn'
import { formatDatetime } from '@/utils/dayjs'
import useSettingsTopbar from '../../hooks/useSettingsTopbar'
import ImportPanel from './ImportPanel'
import TableEntriesGrid, {
  type TableEntriesGridHandle,
} from './TableEntriesGrid'
import { buildColumnFilters } from './tableFilters'
import {
  DATA_TABLES_KEY,
  isSyncedSource,
  SOURCE_META,
  toNestedRows,
} from './tableHelpers'
import TableHistory from './TableHistory'
import { tableSheets } from './tableRowsFile'
import TableTools from './TableTools'

/** The change history button is hidden for now; set to true to bring it back. */
const SHOW_HISTORY: boolean = false

/** Column ids are prefixed so a user column called "id" can't clash with the row id. */
const cellId = (key: string) => `c_${key}`

/**
 * Tables › {table}: the table's rows in a grid they are edited in, with
 * search and paging done by the API. Add, edit and delete appear only when
 * the user's access allows them; synced tables also offer
 * Sync now.
 */
const toRecord = (row: DataTableRow) => ({
  __row: row,
  id: row.id,
  name: row.id,
  ...Object.fromEntries(
    Object.entries(row.values).map(([key, value]) => [cellId(key), value]),
  ),
})

export default function TableEntries({
  tableId,
  onBack,
  onBackToSettings,
  onEdit,
}: {
  tableId: string
  onBack: () => void
  onBackToSettings: () => void
  /** Shows 'Edit table' when given (and the user may manage the table). */
  onEdit?: () => void
}) {
  const { i18n, t } = useLingui()
  const queryClient = useQueryClient()
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE)
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [importing, setImporting] = useState(false)
  const [deletingIds, setDeletingIds] = useState<string[]>([])
  const [isDeleting, setIsDeleting] = useState(false)
  const [isSyncing, setIsSyncing] = useState(false)

  useEffect(() => {
    const timer = window.setTimeout(
      () => setDebouncedSearch(search.trim()),
      300,
    )
    return () => window.clearTimeout(timer)
  }, [search])

  const state = useDataTableState({
    storageKey: `ezofis_data_table_rows_v3_${tableId}`,
  })
  // While open, a table that follows new records re-checks every 5 minutes (the API syncs when due).
  const [followNew, setFollowNew] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const tableQuery = useQuery({
    queryKey: [...DATA_TABLES_KEY, tableId],
    refetchInterval: followNew ? 5 * 60_000 : false,
    queryFn: () => getDataTable(tableId),
  })
  const sort = state.sortState[0]
  const [filterValues, setFilterValues] = useState<Record<string, string>>({})
  const columnFilters = useMemo(
    () => buildColumnFilters(tableQuery.data?.columns ?? [], filterValues),
    [filterValues, tableQuery.data?.columns],
  )
  const filterGroups = useMemo<FilterGroup[]>(
    () =>
      (tableQuery.data?.columns ?? [])
        .filter((column) => column.type !== 'TABLE')
        .map((column) => {
          const group: FilterGroup = {
            id: column.key,
            label: column.label,
            searchPlaceholder: t`Contains…`,
          }
          if (column.type === 'DATE' || column.type === 'DATETIME') {
            group.dataType = 'date'
            group.options = [
              { label: t`Today`, value: 'today' },
              { label: t`Yesterday`, value: 'yesterday' },
              { label: t`This week`, value: 'this_week' },
              { label: t`Last week`, value: 'last_week' },
              { label: t`This month`, value: 'this_month' },
              { label: t`Last month`, value: 'last_month' },
              { label: t`Last 3 months`, value: 'last_3_months' },
              { label: t`This year`, value: 'this_year' },
              { label: t`Custom range`, value: 'custom' },
            ]
          } else if (column.type === 'NUMBER' || column.type === 'CURRENCY') {
            group.dataType = 'number'
            group.options = [{ label: t`Custom range`, value: 'custom' }]
          } else if (column.type === 'BOOLEAN') {
            group.options = [
              { label: t`Yes`, value: 'true' },
              { label: t`No`, value: 'false' },
            ]
          }
          return group
        }),
    [t, tableQuery.data?.columns],
  )
  // The first two columns are always on show as filter chips; the rest sit under "+".
  const filters = useMemo<FilterDefinition[]>(
    () =>
      filterGroups.slice(0, 2).map((group) => ({
        dataType: group.dataType,
        id: group.id,
        label: group.label,
        options: group.options ?? [],
        searchable: !group.options,
        searchPlaceholder: group.searchPlaceholder,
      })),
    [filterGroups],
  )
  const moreFilters = useMemo(() => filterGroups.slice(2), [filterGroups])
  const rowQuery = {
    filters: columnFilters.length ? JSON.stringify(columnFilters) : undefined,
    search: debouncedSearch || undefined,
    // Newest last, so a row added at the end stays there.
    sortBy: sort?.id.startsWith('c_') ? sort.id.slice(2) : '__created',
    sortDesc: sort?.id.startsWith('c_') ? sort.desc : false,
  }

  const rowsKey = [
    ...DATA_TABLES_KEY,
    tableId,
    'rows',
    page,
    pageSize,
    rowQuery,
  ]
  const rowsQuery = useQuery({
    placeholderData: keepPreviousData,
    queryKey: rowsKey,
    refetchInterval: followNew ? 5 * 60_000 : false,
    queryFn: () =>
      listDataTableRows(tableId, {
        page,
        pageSize,
        ...rowQuery,
      }),
  })

  // A big import or sync goes on at the server: show how far it is, then its rows.
  const jobQuery = useQuery({
    queryKey: [...DATA_TABLES_KEY, tableId, 'job'],
    retry: false,
    queryFn: () => getDataTableJob(tableId),
    refetchInterval: ({ state: { data } }) =>
      data?.status === 'RUNNING' ? 2000 : false,
  })
  const job = jobQuery.data
  const isLoadingRows = job?.status === 'RUNNING'
  const wasLoadingRows = useRef(false)
  useEffect(() => {
    if (wasLoadingRows.current && !isLoadingRows) {
      void queryClient.invalidateQueries({ queryKey: DATA_TABLES_KEY })
      if (job?.status === 'FAILED')
        showToast({ message: job.error || t`Import failed.`, variant: 'error' })
    }
    wasLoadingRows.current = isLoadingRows
  }, [isLoadingRows, job, queryClient, t])
  const loadedRows = i18n.number(job?.rows ?? 0)

  const model = tableQuery.data
  useEffect(() => {
    setFollowNew(model?.source.syncMode === 'NEW')
  }, [model?.source.syncMode])
  const permissions = model?.permissions
  const synced = isSyncedSource(model?.source.type)

  // A table that takes new records as they are added syncs each time it is opened.
  const syncedOnOpen = useRef<null | string>(null)
  const syncsOnOpen = synced && model?.source.syncMode === 'NEW'
  useEffect(() => {
    if (!syncsOnOpen || syncedOnOpen.current === tableId) return
    syncedOnOpen.current = tableId
    setIsSyncing(true)
    syncDataTable(tableId)
      .then(() => queryClient.invalidateQueries({ queryKey: DATA_TABLES_KEY }))
      .catch((error: unknown) =>
        showToast({
          message: error instanceof Error ? error.message : t`Sync failed.`,
          variant: 'error',
        }),
      )
      .finally(() => setIsSyncing(false))
  }, [syncsOnOpen, tableId, queryClient, t])
  const deletedCount = deletingIds.length
  const lastSynced = model?.lastSyncedAtUtc
    ? formatDatetime(model.lastSyncedAtUtc, 'datetime')
    : ''
  const interval = model?.source.syncIntervalMinutes ?? 0
  const schedule = !synced
    ? ''
    : model?.source.syncMode === 'NEW'
      ? t`Adds new records automatically`
      : interval <= 0
        ? t`Syncs only when you click Sync now`
        : interval < 60
          ? t`Syncs every ${interval} minutes`
          : interval < 1440
            ? t`Syncs every ${Math.round(interval / 60)} hours`
            : t`Syncs daily`
  const lastSyncError = model?.lastSyncError ?? ''

  const gridRef = useRef<TableEntriesGridHandle>(null)
  useLeaveGuard(true, {
    save: () => gridRef.current?.saveAll() ?? Promise.resolve(true),
    getChangeCount: () => gridRef.current?.getUnsavedCount() ?? 0,
    getItemName: () => model?.name,
  })
  // The row being left is still saving: wait for it before asking about unsaved rows.
  const leave = async (proceed: () => void) => {
    await gridRef.current?.saveAll()
    useLeaveGuardStore.getState().requestLeave(proceed)
  }

  const addEntry = () => {
    // A new row goes after the last one.
    const lastPage = Math.max(
      1,
      Math.ceil((rowsQuery.data?.total ?? 0) / pageSize),
    )
    setImporting(false)
    if (page < lastPage) setPage(lastPage)
    gridRef.current?.addRow()
  }

  const session = authUserStore((current) => current.session)
  const withMyName = (row: DataTableRow): DataTableRow => ({
    ...row,
    modifiedByName:
      row.modifiedByName ||
      [session?.firstName, session?.lastName].filter(Boolean).join(' ') ||
      null,
  })
  const changeRows = (change: (rows: DataTableRow[]) => DataTableRow[]) => {
    queryClient.setQueryData<DataTableRowPage>(rowsKey, (current) => {
      if (!current) return current
      const items = change(current.items)
      return {
        ...current,
        items,
        total: current.total + items.length - current.items.length,
      }
    })
    // The tables list shows the number of rows.
    void queryClient.invalidateQueries({
      exact: true,
      queryKey: DATA_TABLES_KEY,
    })
  }

  const changeColumns = async (
    change: (columns: DataTableColumn[]) => DataTableColumn[],
  ) => {
    try {
      // From the saved table, so someone else's change is kept.
      const current = await getDataTable(tableId)
      const saved = await updateDataTable(tableId, {
        access: current.access,
        columns: change(current.columns),
        description: current.description || '',
        name: current.name,
        source: current.source,
      })
      queryClient.setQueryData([...DATA_TABLES_KEY, tableId], saved)
      showToast({ message: t`Columns saved`, variant: 'success' })
      return true
    } catch (error) {
      showToast({
        message:
          error instanceof Error
            ? error.message
            : t`Could not save the columns.`,
        variant: 'error',
      })
      return false
    }
  }

  const refreshAll = async () => {
    await queryClient.invalidateQueries({ queryKey: DATA_TABLES_KEY })
  }

  const handleSync = async () => {
    setIsSyncing(true)
    try {
      await syncDataTable(tableId)
      await refreshAll()
      showToast({ message: t`Table synced`, variant: 'success' })
    } catch (error) {
      showToast({
        message: error instanceof Error ? error.message : t`Sync failed.`,
        variant: 'error',
      })
    } finally {
      setIsSyncing(false)
    }
  }

  const handleDelete = async () => {
    setIsDeleting(true)
    try {
      await deleteDataTableRows(tableId, deletingIds)
      await refreshAll()
      showToast({
        message:
          deletingIds.length === 1
            ? t`Entry deleted`
            : t`${deletedCount} entries deleted`,
        variant: 'success',
      })
      setDeletingIds([])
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

  const columns: Column[] = useMemo(() => {
    if (!model) return []
    const dataColumns: Column[] = model.columns.map((column) => ({
      className:
        column.type === 'NUMBER' || column.type === 'CURRENCY'
          ? 'tabular-nums'
          : undefined,
      id: cellId(column.key),
      label: column.label,
      minSize: 160,
      size: column.type === 'TEXT' || column.type === 'LONG_TEXT' ? 220 : 170,
      exportValue: (row: Record<string, DataTableRowValue>) => {
        const value = row[cellId(column.key)]
        if (column.type === 'TABLE') return JSON.stringify(toNestedRows(value))
        return (value as number | string | null) ?? ''
      },
    }))
    return [
      ...dataColumns,
      {
        id: '__modifiedAt',
        label: t`Modified At`,
        size: 180,
        exportValue: (row: { __row: DataTableRow }) =>
          formatDatetime(row.__row.modifiedAtUtc, 'datetime'),
      },
      {
        id: '__modifiedBy',
        label: t`Modified By`,
        size: 160,
        exportValue: (row: { __row: DataTableRow }) =>
          row.__row.changedBy || row.__row.modifiedByName || '-',
      },
    ]
  }, [model, t])

  const rows = useMemo(() => {
    const items = (rowsQuery.data?.items || []).map(toRecord)
    return [
      {
        groupCount: items.length,
        groupId: 'all',
        groupKey: '',
        groupValue: '',
        items,
      },
    ]
  }, [rowsQuery.data])

  // In Excel, each table column's lines go to a sheet of their own.
  const extraSheets = (records: unknown[]) =>
    tableSheets(
      model?.columns ?? [],
      records as Record<string, DataTableRowValue>[],
      (record, key) => record[cellId(key)],
      (count) => (count === 1 ? t`1 row` : t`${count} rows`),
    )

  const loadAllRows = async () => {
    const all: DataTableRow[] = []
    for (let next = 1; ; next++) {
      const result = await listDataTableRows(tableId, {
        page: next,
        pageSize: 5000,
        ...rowQuery,
      })
      all.push(...result.items)
      if (!result.items.length || all.length >= result.total) break
    }
    return all.map(toRecord)
  }
  const { table } = useDataTable({
    columns,
    enableRowSelection: false,
    rows,
    state,
  })

  // "Settings > Tables > <table name>" in the top bar; the module crumb goes back to the list.
  // A connected table says where it comes from; a manual one needs no tag.
  const sourceLabel =
    model && synced ? i18n._(SOURCE_META[model.source.type].label) : ''
  const tableLabel = `${model?.name || '…'}${sourceLabel ? ` · ${sourceLabel}` : ''}`
  const breadcrumb = useMemo(
    () => ({
      items: [
        { key: 'settings', label: t`Settings` },
        { key: 'module', label: t`Tables` },
        importing ? { key: 'table', label: tableLabel } : { label: tableLabel },
        ...(importing ? [{ label: t`Import` }] : []),
      ],
      onNavigate: (key: string) => {
        if (key === 'table') {
          setImporting(false)
          void jobQuery.refetch()
          return
        }
        void leave(key === 'settings' ? onBackToSettings : onBack)
      },
    }),

    [tableLabel, importing, jobQuery, onBack, onBackToSettings, t],
  )
  useSettingsTopbar(breadcrumb)

  const actionButtons: ActionButtonDef[] = [
    ...(synced
      ? [
          {
            color: 'gray' as const,
            disabled: isSyncing,
            icon: 'lucide:refresh-cw',
            id: 'sync',
            label: t`Sync now`,
            tooltip: [
              model?.lastSyncedAtUtc
                ? t`Last synced ${lastSynced}`
                : t`Not synced yet`,
              schedule,
            ]
              .filter(Boolean)
              .join(' · '),
            variant: 'outline' as const,
            onClick: () => void handleSync(),
          },
        ]
      : []),
    ...(permissions?.canManage && onEdit
      ? [
          {
            color: 'gray' as const,
            icon: 'lucide:settings-2',
            id: 'edit',
            label: t`Edit table`,
            variant: 'outline' as const,
            onClick: onEdit,
          },
        ]
      : []),
    ...(permissions?.canAdd && model?.source.type === 'MANUAL'
      ? [
          {
            color: 'gray' as const,
            icon: 'lucide:upload',
            id: 'import',
            label: t`Import`,
            variant: 'outline' as const,
            onClick: () => setImporting(true),
          },
        ]
      : []),
  ]

  return (
    <div className='flex h-full min-h-0 flex-col'>
      {tableQuery.isError ? (
        <div className='mx-4 mt-4 flex items-center gap-3 rounded-xl border border-red-3 bg-red-2 p-4 text-red-11'>
          <Icon className='size-5 shrink-0' name='lucide:triangle-alert' />
          <p className='text-13'>
            {tableQuery.error instanceof Error
              ? tableQuery.error.message
              : t`Failed to load the table.`}
          </p>
        </div>
      ) : null}

      {model?.lastSyncError ? (
        <div className='mx-4 mt-4 flex items-center gap-3 rounded-xl border border-orange-4 bg-orange-2 p-3 text-13 text-orange-11'>
          <Icon className='size-4 shrink-0' name='lucide:triangle-alert' />
          <p>{t`Last sync failed: ${lastSyncError}`}</p>
        </div>
      ) : null}

      {isLoadingRows ? (
        <div
          className='mx-4 mt-4 flex items-center gap-3 rounded-xl border border-primary-5 bg-primary-2 p-3 text-13 text-primary-11'
          role='status'
        >
          <Icon
            className='size-4 shrink-0 animate-spin'
            name='lucide:loader-circle'
          />
          <p>{t`Rows are loading: ${loadedRows} so far. You can keep working or leave this page.`}</p>
        </div>
      ) : null}

      <div
        className={cn(
          'flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-muted/50',
          !importing && 'p-4',
        )}
      >
        <AnimatePresence initial={false}>
          {importing && model ? (
            <AnimateFadeIn
              className='flex min-h-0 flex-1 flex-col'
              key='import-panel'
            >
              <ImportPanel
                canReplace={Boolean(permissions?.canDelete)}
                columns={model.columns}
                tableId={tableId}
                tableName={model.name}
                onImported={async () => {
                  setImporting(false)
                  await refreshAll()
                }}
              />
            </AnimateFadeIn>
          ) : null}
        </AnimatePresence>

        {importing ? null : (
          <div className='mb-4'>
            <CustomFilter
              activeFilters={filterValues}
              filters={filters}
              moreFilters={moreFilters}
              searchPlaceholder={t`Search entries...`}
              searchQuery={search}
              showReset={Boolean(search) || columnFilters.length > 0}
              addButton={
                permissions?.canAdd && !synced
                  ? {
                      icon: 'lucide:plus',
                      tooltip: t`Add entry`,
                      onClick: addEntry,
                    }
                  : undefined
              }
              trailingActions={
                <>
                  <TableTools
                    exportName={model?.name || 'table'}
                    extraSheets={extraSheets}
                    isRefreshing={rowsQuery.isFetching}
                    loadAllRows={loadAllRows}
                    refreshLabel={t`Refresh`}
                    table={table}
                    simple
                    onHistory={
                      SHOW_HISTORY ? () => setHistoryOpen(true) : undefined
                    }
                    onRefresh={() => void refreshAll()}
                  />
                  {actionButtons.map((button) => (
                    <IconButton
                      ariaLabel={button.label}
                      color={button.color}
                      disabled={button.id === 'sync' && isSyncing}
                      icon={button.icon}
                      key={button.id}
                      tooltip={button.tooltip || button.label}
                      variant={button.variant}
                      iconClass={cn(
                        button.id === 'sync' && isSyncing && 'animate-spin',
                      )}
                      onClick={button.onClick}
                    />
                  ))}
                </>
              }
              onFilterChange={(id, value) => {
                setFilterValues((current) => {
                  const next = { ...current }
                  if (value) next[id] = value
                  else delete next[id]
                  return next
                })
                setPage(1)
              }}
              onReset={() => {
                setFilterValues({})
                setSearch('')
                setPage(1)
              }}
              onSearchChange={(value) => {
                setSearch(value)
                setPage(1)
              }}
            />
          </div>
        )}

        {importing ? null : (
          <div className='flex min-h-0 flex-1 flex-col'>
            <div className='min-h-0 flex-1 overflow-hidden'>
              {model ? (
                <TableEntriesGrid
                  isLoading={rowsQuery.isLoading}
                  model={model}
                  ref={gridRef}
                  rows={rowsQuery.data?.items ?? []}
                  rowSize='default'
                  visibleColumns={table
                    .getVisibleLeafColumns()
                    .map(({ id }) => (id.startsWith('c_') ? id.slice(2) : id))}
                  onColumnsChange={changeColumns}
                  onDelete={setDeletingIds}
                  onRowAdded={(row, afterId) =>
                    changeRows((items) => {
                      const at = afterId
                        ? items.findIndex((item) => item.id === afterId)
                        : -1
                      const next = [...items]
                      next.splice(
                        at < 0 ? next.length : at + 1,
                        0,
                        withMyName(row),
                      )
                      return next
                    })
                  }
                  onRowSaved={(row) =>
                    changeRows((items) =>
                      items.map((item) =>
                        item.id === row.id ? withMyName(row) : item,
                      ),
                    )
                  }
                />
              ) : null}
            </div>
            <Pagination
              className='mt-4 shrink-0'
              itemLabel={t`Entries`}
              page={page}
              pageSize={pageSize}
              showPageNumbers={false}
              totalItems={rowsQuery.data?.total ?? 0}
              onPageChange={setPage}
              onPageSizeChange={(size) => {
                setPageSize(size)
                setPage(1)
              }}
            />
          </div>
        )}
      </div>

      <TableHistory
        columns={model?.columns ?? []}
        opened={historyOpen}
        tableId={tableId}
        onClose={() => setHistoryOpen(false)}
      />

      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Yes, Delete`}
        isConfirming={isDeleting}
        opened={deletingIds.length > 0}
        title={t`Delete Entries`}
        variant='danger'
        description={
          deletingIds.length === 1
            ? t`Delete this entry? This can't be undone.`
            : t`Delete ${deletedCount} entries? This can't be undone.`
        }
        onCancel={() => setDeletingIds([])}
        onConfirm={() => void handleDelete()}
      />
    </div>
  )
}
