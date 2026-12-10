import { useLingui } from '@lingui/react/macro'
import {
  keepPreviousData,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import { AnimatePresence } from 'motion/react'
import { useEffect, useMemo, useState } from 'react'
import type { RowSize } from '@/components/base/data-table/types'
import type { Column } from '@/components/base/data-table/types'
import {
  addDataTableRow,
  type DataTableColumn,
  type DataTable as DataTableModel,
  type DataTableRow,
  type DataTableRowValue,
  deleteDataTableRows,
  getDataTable,
  listDataTableRows,
  syncDataTable,
  updateDataTableRow,
} from '@/api/v6/dataTables'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import DataTable from '@/components/base/data-table/DataTable'
import useDataTable from '@/components/base/data-table/hooks/useDataTable'
import useDataTableState from '@/components/base/data-table/hooks/useDataTableState'
import Icon from '@/components/base/icon/Icon'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import InputText from '@/components/base/inputs/InputText'
import InputTextarea from '@/components/base/inputs/InputTextarea'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import Modal from '@/components/base/Modal'
import Pagination from '@/components/base/pagination/Pagination'
import showToast from '@/components/base/toast/showToast'
import { AnimateFadeIn } from '@/components/common/animations'
import CustomFilter from '@/components/common/CustomFilter'
import cn from '@/utils/cn'
import { formatDatetime } from '@/utils/dayjs'
import SettingsPageHeader from '../SettingsPageHeader'
import ImportPanel from './ImportPanel'
import NestedRowsField from './NestedRowsField'
import SlaStepsField, { slaStepsProblem } from './SlaStepsField'
import {
  DATA_TABLES_KEY,
  isSyncedSource,
  TableSourceBadge,
  toNestedRows,
} from './tableHelpers'
import TableTools from './TableTools'

type Editing = { row: DataTableRow | null } | null

/** Column ids are prefixed so a user column called "id" can't clash with the row id. */
const cellId = (key: string) => `c_${key}`

const displayValue = (column: DataTableColumn, value: DataTableRowValue) => {
  if (value === null || value === undefined || value === '') return '-'
  if (column.type === 'BOOLEAN')
    return value === true || value === 'true' ? '✓' : '✗'
  if (column.type === 'DATE') return formatDatetime(String(value))
  if (column.type === 'DATETIME')
    return formatDatetime(String(value), 'datetime')
  if (column.type === 'CURRENCY' && !Number.isNaN(Number(value)))
    return Number(value).toLocaleString(undefined, {
      maximumFractionDigits: 2,
      minimumFractionDigits: 2,
    })
  return String(value)
}

/**
 * Settings › Tables › {table}: the table's rows in the data table, with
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
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [editing, setEditing] = useState<Editing>(null)
  const [importing, setImporting] = useState(false)
  // The Table-column chip opens its nested rows in a popup.
  const [nestedView, setNestedView] = useState<null | {
    column: DataTableModel['columns'][number]
    rows: ReturnType<typeof toNestedRows>
  }>(null)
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

  // While open, a table that follows new records re-checks every 5 minutes (the API syncs when due).
  const [followNew, setFollowNew] = useState(false)
  const tableQuery = useQuery({
    queryKey: [...DATA_TABLES_KEY, tableId],
    refetchInterval: followNew ? 5 * 60_000 : false,
    queryFn: () => getDataTable(tableId),
  })
  const rowsQuery = useQuery({
    placeholderData: keepPreviousData,
    queryKey: [
      ...DATA_TABLES_KEY,
      tableId,
      'rows',
      page,
      pageSize,
      debouncedSearch,
    ],
    refetchInterval: followNew ? 5 * 60_000 : false,
    queryFn: () =>
      listDataTableRows(tableId, {
        page,
        pageSize,
        search: debouncedSearch || undefined,
      }),
  })

  const model = tableQuery.data
  useEffect(() => {
    setFollowNew(model?.source.syncMode === 'NEW')
  }, [model?.source.syncMode])
  const permissions = model?.permissions
  const synced = isSyncedSource(model?.source.type)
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
      renderCell: (row: Record<string, DataTableRowValue>) => {
        const value = row[cellId(column.key)]
        if (column.type === 'TABLE') {
          const nested = toNestedRows(value)
          const count = nested.length
          return count ? (
            <button
              className='inline-flex cursor-pointer items-center gap-1 rounded-full bg-primary-3 px-2 py-0.5 text-12 font-medium text-primary-11 transition-colors hover:bg-primary-4 active:bg-primary-5'
              type='button'
              onClick={(event) => {
                event.stopPropagation()
                setNestedView({ column, rows: nested })
              }}
            >
              <Icon className='size-3.5' name='lucide:table-2' />
              {count === 1 ? t`1 row` : t`${count} rows`}
            </button>
          ) : (
            '-'
          )
        }
        if (column.type === 'URL' && typeof value === 'string' && value)
          return (
            <a
              className='text-primary-11 hover:underline'
              href={value}
              rel='noreferrer'
              target='_blank'
              onClick={(event) => event.stopPropagation()}
            >
              {value}
            </a>
          )
        return displayValue(column, value)
      },
    }))
    // Synced (connector) tables show no row menu; their rows come from the source.
    const canChange =
      !isSyncedSource(model?.source.type) &&
      (permissions?.canEdit || permissions?.canDelete)
    return [
      ...dataColumns,
      {
        id: '__modifiedAt',
        label: t`Modified At`,
        size: 180,
        renderCell: (row: { __row: DataTableRow }) =>
          formatDatetime(row.__row.modifiedAtUtc, 'datetime'),
      },
      {
        id: '__modifiedBy',
        label: t`Modified By`,
        size: 160,
        renderCell: (row: { __row: DataTableRow }) =>
          row.__row.modifiedByName || '-',
      },
      ...(canChange
        ? [
            {
              className: 'p-1',
              enableHiding: false,
              enableSorting: false,
              hideHeader: true,
              id: 'actions',
              isDisplayColumn: true,
              label: t`Actions`,
              size: 48,
              renderCell: (row: { __row: DataTableRow }) => (
                <div className='flex items-center justify-center'>
                  <Menu
                    position='bottom-end'
                    width={180}
                    target={
                      <IconButton
                        ariaLabel={t`Entry actions`}
                        color='gray'
                        icon='lucide:more-vertical'
                        size='md'
                        variant='ghost'
                      />
                    }
                  >
                    {permissions?.canEdit ? (
                      <MenuItem
                        icon='lucide:pencil'
                        label={t`Edit entry`}
                        onClick={() => setEditing({ row: row.__row })}
                      />
                    ) : null}
                    {permissions?.canDelete ? (
                      <MenuItem
                        icon='lucide:trash-2'
                        iconClass='text-red-11'
                        label={t`Delete entry`}
                        onClick={() => setDeletingIds([row.__row.id])}
                      />
                    ) : null}
                  </Menu>
                </div>
              ),
            } satisfies Column,
          ]
        : []),
    ]
  }, [model, permissions, t])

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

  // Checkbox and first column stay on the left while scrolling; actions on the right.
  const firstColumnKey = model?.columns[0]?.key
  const state = useDataTableState({
    initialPinState: { left: ['select'] },
    storageKey: `ezofis_data_table_rows_v2_${tableId}`,
  })
  const { setPinState } = state
  useEffect(() => {
    if (!firstColumnKey) return
    const first = cellId(firstColumnKey)
    setPinState((prev) =>
      prev.left?.includes(first)
        ? prev
        : {
            ...prev,
            left: [
              ...(prev.left || []).filter(
                (id) => id.startsWith('c_') === false,
              ),
              first,
            ],
          },
    )
  }, [firstColumnKey, setPinState])
  const [rowSize, setRowSize] = useState<RowSize>('default')
  const loadAllRows = async () => {
    const all: DataTableRow[] = []
    for (let next = 1; ; next++) {
      const result = await listDataTableRows(tableId, {
        page: next,
        pageSize: 500,
        search: debouncedSearch || undefined,
      })
      all.push(...result.items)
      if (!result.items.length || all.length >= result.total) break
    }
    return all.map(toRecord)
  }
  const { table } = useDataTable({
    columns,
    enableRowSelection: Boolean(permissions?.canDelete),
    rows,
    state,
  })

  if (editing && model) {
    return (
      <RowEditor
        columns={model.columns}
        isSla={model.source.type === 'SLA'}
        key={editing.row?.id ?? 'new'}
        row={editing.row}
        tableId={tableId}
        tableName={model.name}
        onBackToSettings={onBackToSettings}
        onCancel={() => setEditing(null)}
        onSaved={async () => {
          setEditing(null)
          await refreshAll()
        }}
      />
    )
  }

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <SettingsPageHeader
        title={model?.name || t`Tables`}
        actions={
          <div className='flex flex-wrap items-center gap-2'>
            {synced ? (
              <Button
                color='gray'
                icon='lucide:refresh-cw'
                iconClass={cn(isSyncing && 'animate-spin')}
                label={t`Sync now`}
                loading={isSyncing}
                variant='outline'
                title={[
                  model?.lastSyncedAtUtc
                    ? t`Last synced ${lastSynced}`
                    : t`Not synced yet`,
                  schedule,
                ]
                  .filter(Boolean)
                  .join(' · ')}
                onClick={() => void handleSync()}
              />
            ) : null}
            {permissions?.canManage && onEdit ? (
              <Button
                color='gray'
                icon='lucide:settings-2'
                label={t`Edit table`}
                variant='outline'
                onClick={onEdit}
              />
            ) : null}
            {permissions?.canAdd && model?.source.type !== 'SLA' ? (
              <Button
                color='gray'
                icon='lucide:download'
                label={t`Import`}
                variant='outline'
                onClick={() => {
                  setEditing(null)
                  setImporting(true)
                }}
              />
            ) : null}
            {permissions?.canAdd ? (
              <Button
                icon='lucide:plus'
                label={t`Add entry`}
                onClick={() => setEditing({ row: null })}
              />
            ) : null}
          </div>
        }
        leading={
          <div className='flex min-w-0 items-center gap-3'>
            <IconButton
              ariaLabel={t`Back to tables`}
              color='gray'
              icon='lucide:arrow-left'
              variant='ghost'
              onClick={onBack}
            />
            <div className='min-w-0'>
              <div className='flex items-center gap-2'>
                <p className='truncate text-15 font-semibold text-gray-12'>
                  {model?.name || '…'}
                </p>
                {model ? <TableSourceBadge type={model.source.type} /> : null}
              </div>
            </div>
          </div>
        }
        onBack={onBackToSettings}
      />

      <Modal
        opened={Boolean(nestedView)}
        width={960}
        onClose={() => setNestedView(null)}
      >
        {nestedView ? (
          <div className='flex flex-col gap-3 p-5'>
            <div className='flex items-center justify-between gap-3'>
              <div className='flex min-w-0 items-center gap-2'>
                <span className='flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary-3 text-primary-11'>
                  <Icon className='size-4' name='lucide:table-2' />
                </span>
                <h2 className='truncate text-15 font-semibold text-gray-12'>
                  {nestedView.column.label}
                </h2>
              </div>
              <IconButton
                ariaLabel={t`Close`}
                color='gray'
                icon='lucide:x'
                size='sm'
                variant='ghost'
                onClick={() => setNestedView(null)}
              />
            </div>
            <NestedRowsField
              columns={nestedView.column.columns}
              label=''
              readOnly={true}
              required={false}
              rows={nestedView.rows}
              tall={true}
              onChange={() => {}}
            />
          </div>
        ) : null}
      </Modal>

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

      <div className='flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-muted/50 p-4'>
        <AnimatePresence initial={false}>
          {importing && model ? (
            <AnimateFadeIn className='mb-3' key='import-panel'>
              <ImportPanel
                canReplace={Boolean(permissions?.canDelete)}
                columns={model.columns}
                tableId={tableId}
                onClose={() => setImporting(false)}
                onImported={async () => {
                  setImporting(false)
                  await refreshAll()
                }}
              />
            </AnimateFadeIn>
          ) : null}
        </AnimatePresence>

        <div className='mb-3'>
          <CustomFilter
            activeFilters={{}}
            filters={[]}
            searchPlaceholder={t`Search entries...`}
            searchQuery={search}
            showReset={Boolean(search)}
            trailingActions={
              <TableTools
                exportName={model?.name || 'table'}
                isRefreshing={rowsQuery.isFetching}
                loadAllRows={loadAllRows}
                refreshLabel={t`Refresh entries`}
                rowSize={rowSize}
                table={table}
                onRefresh={() => void refreshAll()}
                onRowSizeChange={setRowSize}
              />
            }
            onFilterChange={() => {}}
            onReset={() => {
              setSearch('')
              setPage(1)
            }}
            onSearchChange={(value) => {
              setSearch(value)
              setPage(1)
            }}
          />
        </div>

        <div className='flex min-h-0 flex-1 flex-col'>
          <div className='min-h-0 flex-1 overflow-hidden'>
            <DataTable
              emptyIcon='lucide:rows-3'
              emptyTitle={t`No entries yet`}
              hideActionBar={true}
              hideFilters={true}
              hideGrouping={true}
              hideGroupItemCountOnHover={true}
              hideReload={true}
              hideSearch={true}
              isLoading={tableQuery.isLoading || rowsQuery.isLoading}
              isReLoading={rowsQuery.isFetching && !rowsQuery.isLoading}
              isSticky={true}
              pageSize={pageSize}
              rowSize={rowSize}
              stickyHeader={true}
              table={table}
              bulkActions={
                permissions?.canDelete
                  ? [
                      {
                        danger: true,
                        icon: 'lucide:trash-2',
                        id: 'delete',
                        label: t`Delete`,
                        onClick: (ids) => setDeletingIds(ids),
                      },
                    ]
                  : undefined
              }
              emptyDescription={
                synced
                  ? t`Nothing came from the source yet. Click Sync now, or add an entry.`
                  : permissions?.canAdd
                    ? t`Add the first entry to start using this table.`
                    : t`This table has no entries yet.`
              }
              onEmptyPrimaryAction={
                permissions?.canAdd
                  ? () => setEditing({ row: null })
                  : undefined
              }
              onReload={() => void rowsQuery.refetch()}
            />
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
      </div>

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

function RowEditor({
  columns,
  isSla,
  row,
  tableId,
  tableName,
  onBackToSettings,
  onCancel,
  onSaved,
}: {
  columns: DataTableModel['columns']
  /** The SLA Steps column gets the SLA step editor. */
  isSla: boolean
  row: DataTableRow | null
  tableId: string
  tableName: string
  onBackToSettings: () => void
  onCancel: () => void
  onSaved: () => Promise<void> | void
}) {
  const { i18n, t } = useLingui()
  const [values, setValues] = useState<Record<string, DataTableRowValue>>(
    () => ({ ...(row?.values || {}) }),
  )
  const [isSaving, setIsSaving] = useState(false)
  const [showErrors, setShowErrors] = useState(false)

  const missing = columns.filter(
    (column) =>
      column.required &&
      column.type !== 'BOOLEAN' &&
      (column.type === 'TABLE'
        ? toNestedRows(values[column.key]).length === 0
        : values[column.key] === null ||
          values[column.key] === undefined ||
          String(values[column.key]).trim() === ''),
  )

  const missingLabel = missing[0]?.label ?? ''

  const handleSave = async () => {
    if (missing.length) {
      setShowErrors(true)
      showToast({
        message: t`${missingLabel} is required.`,
        variant: 'error',
      })
      return
    }
    const stepsProblem = isSla
      ? slaStepsProblem(toNestedRows(values.sla_steps))
      : null
    if (stepsProblem) {
      setShowErrors(true)
      showToast({ message: i18n._(stepsProblem), variant: 'error' })
      return
    }
    setIsSaving(true)
    try {
      if (row) await updateDataTableRow(tableId, row.id, values)
      else await addDataTableRow(tableId, values)
      showToast({
        message: row ? t`Entry saved` : t`Entry added`,
        variant: 'success',
      })
      await onSaved()
    } catch (error) {
      showToast({
        message:
          error instanceof Error ? error.message : t`Could not save the entry.`,
        variant: 'error',
      })
    } finally {
      setIsSaving(false)
    }
  }

  // A page of its own: back arrow and actions in the header, the form scrolls below.
  return (
    <div className='flex h-full min-h-0 flex-col'>
      <SettingsPageHeader
        title={tableName}
        actions={
          <div className='flex items-center gap-2'>
            <Button
              color='gray'
              label={t`Cancel`}
              variant='outline'
              onClick={onCancel}
            />
            <Button
              icon='lucide:check'
              label={t`Save`}
              loading={isSaving}
              onClick={() => void handleSave()}
            />
          </div>
        }
        leading={
          <div className='flex min-w-0 items-center gap-3'>
            <IconButton
              ariaLabel={t`Back to entries`}
              color='gray'
              icon='lucide:arrow-left'
              variant='ghost'
              onClick={onCancel}
            />
            <div className='min-w-0'>
              <p className='truncate text-15 font-semibold text-gray-12'>
                {row ? t`Edit entry` : t`Add entry`}
              </p>
              <p className='truncate text-12 text-gray-11'>{tableName}</p>
            </div>
          </div>
        }
        onBack={onBackToSettings}
      />
      <div className='min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-5'>
        <div className='mx-auto grid w-full max-w-6xl gap-x-5 gap-y-4 md:grid-cols-2 xl:grid-cols-3'>
          {columns.map((column) => {
            const value = values[column.key]
            const error =
              showErrors && missing.some((item) => item.key === column.key)
                ? t`Required`
                : ''
            if (isSla && column.key === 'sla_steps') {
              return (
                <SlaStepsField
                  key={column.key}
                  rows={toNestedRows(value)}
                  showErrors={showErrors}
                  onChange={(next) =>
                    setValues((prev) => ({ ...prev, [column.key]: next }))
                  }
                />
              )
            }
            if (column.type === 'TABLE') {
              return (
                <NestedRowsField
                  columns={column.columns}
                  key={column.key}
                  label={column.label}
                  readOnly={false}
                  required={column.required}
                  rows={toNestedRows(value)}
                  onChange={(next) =>
                    setValues((prev) => ({ ...prev, [column.key]: next }))
                  }
                />
              )
            }
            if (column.type === 'LONG_TEXT') {
              return (
                <div className='md:col-span-2' key={column.key}>
                  <InputTextarea
                    error={error}
                    label={column.label}
                    required={column.required}
                    value={
                      value === null || value === undefined ? '' : String(value)
                    }
                    onChange={(next) =>
                      setValues((prev) => ({ ...prev, [column.key]: next }))
                    }
                  />
                </div>
              )
            }
            if (column.type === 'BOOLEAN') {
              return (
                <div className='flex items-end pb-2' key={column.key}>
                  <InputSwitch
                    checked={value === true || value === 'true'}
                    label={column.label}
                    onChange={(checked) =>
                      setValues((prev) => ({ ...prev, [column.key]: checked }))
                    }
                  />
                </div>
              )
            }
            return (
              <InputText
                error={error}
                key={column.key}
                label={column.label}
                required={column.required}
                type={
                  column.type === 'NUMBER' || column.type === 'CURRENCY'
                    ? 'number'
                    : column.type === 'DATE'
                      ? 'date'
                      : column.type === 'DATETIME'
                        ? 'datetime-local'
                        : column.type === 'EMAIL'
                          ? 'email'
                          : column.type === 'PHONE'
                            ? 'tel'
                            : column.type === 'URL'
                              ? 'url'
                              : 'text'
                }
                value={
                  value === null || value === undefined ? '' : String(value)
                }
                onChange={(next) =>
                  setValues((prev) => ({ ...prev, [column.key]: next }))
                }
              />
            )
          })}
        </div>
      </div>
    </div>
  )
}
