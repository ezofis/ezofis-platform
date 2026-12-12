import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import type { RowSize } from '@/components/base/data-table/types'
import type { Column } from '@/components/base/data-table/types'
import {
  type DataTableListItem,
  deleteDataTable,
  getDataTableUsage,
  listDataTables,
  syncDataTable,
} from '@/api/v6/dataTables'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import DataTable from '@/components/base/data-table/DataTable'
import useDataTable from '@/components/base/data-table/hooks/useDataTable'
import useDataTableState from '@/components/base/data-table/hooks/useDataTableState'
import Icon from '@/components/base/icon/Icon'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import Pagination from '@/components/base/pagination/Pagination'
import showToast from '@/components/base/toast/showToast'
import CustomFilter from '@/components/common/CustomFilter'
import { formatDatetime } from '@/utils/dayjs'
import SettingsPageHeader from '../SettingsPageHeader'
import DeletedTables from './DeletedTables'
import TableCreate from './TableCreate'
import {
  DATA_TABLES_KEY,
  isSyncedSource,
  SOURCE_META,
  TableSourceBadge,
} from './tableHelpers'
import TableTools from './TableTools'
import TableWizard from './TableWizard'

type View = { id: string; kind: 'edit' } | { kind: 'create' } | { kind: 'list' }

/**
 * The tables list. "manage" (Settings): create, edit and delete tables.
 * "use" (the Tables menu): open a table to work with its rows, as well as the above.
 */
export function TablesList({
  mode,
  onBack,
  onCreate,
  onEdit,
  onOpen,
}: {
  mode: 'manage' | 'use'
  onBack?: () => void
  onCreate?: () => void
  onEdit?: (id: string) => void
  onOpen?: (id: string) => void
}) {
  const { i18n, t } = useLingui()
  const queryClient = useQueryClient()
  const tablesQuery = useQuery({
    queryFn: listDataTables,
    queryKey: DATA_TABLES_KEY,
  })
  const [search, setSearch] = useState('')
  const [sourceFilter, setSourceFilter] = useState('')
  const [accessFilter, setAccessFilter] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [deleting, setDeleting] = useState<DataTableListItem | null>(null)

  const [showDeleted, setShowDeleted] = useState(false)
  // What uses the table is looked up when the delete dialog opens.
  const usageQuery = useQuery({
    enabled: Boolean(deleting),
    queryKey: [...DATA_TABLES_KEY, deleting?.id, 'usage'],
    staleTime: 0,
    queryFn: () => getDataTableUsage(deleting!.id),
  })
  const usage = usageQuery.data

  const deleteMutation = useMutation({
    mutationFn: ({ force, id }: { force: boolean; id: string }) =>
      deleteDataTable(id, force),
    onError: (error) =>
      showToast({
        message:
          error instanceof Error ? error.message : t`Could not delete table`,
        variant: 'error',
      }),
    onSuccess: () => {
      showToast({
        message: t`Table deleted. You can bring it back from Recently deleted.`,
        variant: 'success',
      })
      setDeleting(null)
      void queryClient.invalidateQueries({ queryKey: DATA_TABLES_KEY })
    },
  })

  // Sync icon next to Entries: pulls the connector's latest data into the table.
  const [syncingId, setSyncingId] = useState<null | string>(null)
  const handleSync = async (row: DataTableListItem) => {
    setSyncingId(row.id)
    try {
      await syncDataTable(row.id)
      await queryClient.invalidateQueries({ queryKey: DATA_TABLES_KEY })
      showToast({ message: t`Table synced`, variant: 'success' })
    } catch (error) {
      showToast({
        message: error instanceof Error ? error.message : t`Sync failed`,
        variant: 'error',
      })
    } finally {
      setSyncingId(null)
    }
  }

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    return (tablesQuery.data || []).filter((item) => {
      if (sourceFilter && item.sourceType !== sourceFilter) return false
      if (accessFilter === 'manage' && !item.permissions.canManage) return false
      if (accessFilter === 'shared' && item.permissions.canManage) return false
      if (!query) return true
      return (
        item.name.toLowerCase().includes(query) ||
        (item.description || '').toLowerCase().includes(query)
      )
    })
  }, [accessFilter, search, sourceFilter, tablesQuery.data])

  const rows = useMemo(() => {
    const items = filtered.slice((page - 1) * pageSize, page * pageSize)
    return [
      {
        groupCount: items.length,
        groupId: 'all',
        groupKey: '',
        groupValue: '',
        items,
      },
    ]
  }, [filtered, page, pageSize])

  const actionsMenu = (row: DataTableListItem) =>
    row.permissions.canManage && onEdit ? (
      <Menu
        position='bottom-end'
        width={180}
        target={
          mode === 'use' ? (
            <button
              aria-label={t`Table actions`}
              className='flex w-7 items-center justify-center border-l border-gray-6 text-gray-12 transition-colors hover:bg-gray-3 active:bg-gray-4'
              type='button'
            >
              <Icon className='size-4' name='lucide:more-vertical' />
            </button>
          ) : (
            <IconButton
              ariaLabel={t`Table actions`}
              color='gray'
              icon='lucide:more-vertical'
              size='md'
              variant='ghost'
            />
          )
        }
      >
        <MenuItem
          icon='lucide:pencil'
          label={t`Edit table`}
          onClick={() => onEdit?.(row.id)}
        />
        <MenuItem
          icon='lucide:trash-2'
          iconClass='text-red-11'
          label={t`Delete`}
          onClick={() => setDeleting(row)}
        />
      </Menu>
    ) : null

  const columns: Column[] = useMemo(
    () => [
      {
        className: 'font-medium text-gray-12',
        id: 'name',
        label: t`Name`,
        size: 280,
        renderCell: (row: DataTableListItem) => (
          <button
            className='group flex min-w-0 cursor-pointer items-center gap-2 text-left transition-colors hover:text-primary-11 active:text-primary-12'
            type='button'
            onClick={() =>
              mode === 'use'
                ? onOpen?.(row.id)
                : row.permissions.canManage && onEdit?.(row.id)
            }
          >
            <Icon
              className='size-4 shrink-0 text-primary-10'
              name={SOURCE_META[row.sourceType]?.icon || 'lucide:table-2'}
            />
            <span className='truncate underline-offset-2 group-hover:underline'>
              {row.name}
            </span>
          </button>
        ),
      },
      {
        id: 'description',
        label: t`Description`,
        size: 260,
        renderCell: (row: DataTableListItem) => (
          <span className='block truncate' title={row.description || ''}>
            {row.description || '-'}
          </span>
        ),
      },
      {
        id: 'sourceType',
        label: t`Source Type`,
        minSize: 170,
        size: 170,
        renderCell: (row: DataTableListItem) => (
          <TableSourceBadge type={row.sourceType} />
        ),
      },
      {
        id: 'rowCount',
        label: t`Rows`,
        minSize: 120,
        size: 120,
        renderCell: (row: DataTableListItem) => i18n.number(row.rowCount ?? 0),
      },
      {
        id: 'lastSyncedAtUtc',
        label: t`Last Synced`,
        minSize: 190,
        size: 200,
        renderCell: (row: DataTableListItem) =>
          isSyncedSource(row.sourceType) && row.lastSyncedAtUtc
            ? formatDatetime(row.lastSyncedAtUtc, 'datetime')
            : '-',
      },
      {
        id: 'modifiedAtUtc',
        label: t`Modified At`,
        minSize: 190,
        size: 200,
        renderCell: (row: DataTableListItem) =>
          formatDatetime(row.modifiedAtUtc, 'datetime'),
      },
      {
        id: 'modifiedByName',
        label: t`Modified By`,
        minSize: 160,
        size: 180,
        renderCell: (row: DataTableListItem) => row.modifiedByName || '-',
      },
      {
        className: 'p-1',
        enableHiding: false,
        enableSorting: false,
        hideHeader: true,
        id: 'actions',
        isDisplayColumn: true,
        label: t`Actions`,
        size: mode === 'use' ? 184 : 48,
        renderCell: (row: DataTableListItem) =>
          mode === 'use' ? (
            <div className='flex items-center justify-end gap-1.5 pr-2'>
              {isSyncedSource(row.sourceType) ? (
                <IconButton
                  ariaLabel={t`Sync now`}
                  color='gray'
                  disabled={syncingId === row.id}
                  icon='lucide:refresh-cw'
                  iconClass={syncingId === row.id ? 'animate-spin' : undefined}
                  size='sm'
                  tooltip={t`Sync now`}
                  variant='outline'
                  onClick={() => void handleSync(row)}
                />
              ) : null}
              {/* Entries and the menu, as one split button. */}
              <div className='inline-flex h-7 items-stretch overflow-hidden rounded-md border border-gray-6'>
                <button
                  className='inline-flex items-center gap-1.5 px-2.5 text-13 font-medium whitespace-nowrap text-primary-11 transition-colors hover:bg-primary-4 hover:text-primary-12 active:bg-primary-5'
                  type='button'
                  onClick={() => onOpen?.(row.id)}
                >
                  <Icon className='size-4' name='lucide:layers' />
                  {t`Entries`}
                </button>
                {actionsMenu(row)}
              </div>
            </div>
          ) : (
            <div className='flex items-center justify-center'>
              {actionsMenu(row)}
            </div>
          ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [i18n, mode, onEdit, onOpen, syncingId, t],
  )

  // The Name column stays in place while the rest scrolls sideways.
  const state = useDataTableState({
    initialPinState: { left: ['name'] },
    storageKey: 'ezofis_settings_data_tables_state_v2',
  })
  const { setPinState } = state
  useEffect(() => {
    setPinState((prev) =>
      prev.left?.includes('name')
        ? prev
        : { ...prev, left: [...(prev.left || []), 'name'] },
    )
  }, [setPinState])
  const [rowSize, setRowSize] = useState<RowSize>('default')
  const { table } = useDataTable({
    columns,
    enableRowSelection: false,
    rows,
    state,
  })

  const deletingName = deleting?.name ?? ''
  const usedBy = usage?.inUse ? usage.summary : ''

  return (
    <div className='flex h-full min-h-0 flex-col'>
      <SettingsPageHeader title={t`Tables`} onBack={onBack} />
      {tablesQuery.isError ? (
        <div className='mx-4 mt-4 flex items-center gap-3 rounded-xl border border-red-3 bg-red-2 p-4 text-red-11'>
          <Icon className='size-5 shrink-0' name='lucide:triangle-alert' />
          <p className='text-13'>
            {tablesQuery.error instanceof Error
              ? tablesQuery.error.message
              : t`Failed to load tables.`}
          </p>
        </div>
      ) : null}

      <div className='flex min-h-0 flex-1 flex-col overflow-hidden bg-surface-muted/50 p-4'>
        <div className='mb-3'>
          <CustomFilter
            searchPlaceholder={t`Search tables...`}
            searchQuery={search}
            showReset={Boolean(search || sourceFilter || accessFilter)}
            activeFilters={{
              ...(sourceFilter ? { source: sourceFilter } : {}),
              ...(accessFilter ? { access: accessFilter } : {}),
            }}
            addButton={
              onCreate
                ? {
                    label: t`New Table`,
                    tooltip: t`New Table`,
                    onClick: onCreate,
                  }
                : undefined
            }
            filters={[
              {
                id: 'access',
                label: t`Sharing`,
                options: [
                  { label: t`Managed by me`, value: 'manage' },
                  { label: t`Shared with me`, value: 'shared' },
                ],
              },
              {
                id: 'source',
                label: t`Source`,
                options: (
                  [
                    'MANUAL',
                    'SLA',
                    'GOOGLE_SHEETS',
                    'ONEDRIVE',
                    'DROPBOX',
                    'QUICKBOOKS',
                    'SAP_XSUAA',
                  ] as const
                ).map((type) => ({
                  label: i18n._(SOURCE_META[type].label),
                  value: type,
                })),
              },
            ]}
            trailingActions={
              <>
                <Button
                  label={t`Recently deleted`}
                  size='sm'
                  variant='outline'
                  onClick={() => setShowDeleted(true)}
                />
                <TableTools
                  exportName='tables'
                  isRefreshing={tablesQuery.isFetching}
                  loadAllRows={async () => filtered}
                  refreshLabel={t`Refresh tables`}
                  rowSize={rowSize}
                  table={table}
                  onRefresh={() => void tablesQuery.refetch()}
                  onRowSizeChange={setRowSize}
                />
              </>
            }
            onFilterChange={(id, value) => {
              if (id === 'source') setSourceFilter(value)
              if (id === 'access') setAccessFilter(value)
              setPage(1)
            }}
            onReset={() => {
              setSearch('')
              setSourceFilter('')
              setAccessFilter('')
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
              emptyIcon='lucide:table-2'
              emptyTitle={t`No tables yet`}
              hideActionBar={true}
              hideExport={true}
              hideFilters={true}
              hideGrouping={true}
              hideGroupItemCountOnHover={true}
              hideReload={true}
              hideSearch={true}
              isLoading={tablesQuery.isLoading}
              isReLoading={false}
              isSticky={true}
              pageSize={pageSize}
              rowSize={rowSize}
              stickyHeader={true}
              table={table}
              emptyDescription={
                onCreate
                  ? t`Add rows by hand or sync them from a connection, then use them in your forms.`
                  : t`No tables are shared with you yet.`
              }
              onEmptyPrimaryAction={onCreate}
              onReload={() => void tablesQuery.refetch()}
            />
          </div>
          <Pagination
            className='mt-4 shrink-0'
            itemLabel={t`Tables`}
            page={page}
            pageSize={pageSize}
            showPageNumbers={false}
            totalItems={filtered.length}
            onPageChange={setPage}
            onPageSizeChange={(size) => {
              setPageSize(size)
              setPage(1)
            }}
          />
        </div>
      </div>

      <DeletedTables
        opened={showDeleted}
        onClose={() => setShowDeleted(false)}
      />
      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={usedBy ? t`Delete anyway` : t`Yes, Delete`}
        isConfirming={deleteMutation.isPending || usageQuery.isLoading}
        opened={Boolean(deleting)}
        title={t`Delete Table`}
        variant='danger'
        description={
          usedBy
            ? t`"${deletingName}" is used by ${usedBy}. They will stop finding it if you delete it. Its rows are kept and you can bring it back from Recently deleted.`
            : t`Delete "${deletingName}" and all of its rows? Forms that look up values from it will stop finding them. You can bring it back from Recently deleted.`
        }
        onCancel={() => setDeleting(null)}
        onConfirm={() =>
          deleting &&
          deleteMutation.mutate({ force: Boolean(usedBy), id: deleting.id })
        }
      />
    </div>
  )
}

/**
 * Settings › Tables: the tenant's data tables (GET /data-tables) — manual
 * tables or ones synced from OneDrive / QuickBooks — with a wizard to create
 * or edit one and an entries view to work with its rows. Forms use these
 * tables for lookups. The list only shows tables the user may view.
 */
export default function TablesSettings({ onBack }: { onBack: () => void }) {
  const [view, setView] = useState<View>({ kind: 'list' })
  const toList = () => setView({ kind: 'list' })

  if (view.kind === 'create') {
    return (
      <TableCreate
        onBackToSettings={onBack}
        onCancel={toList}
        onSaved={toList}
      />
    )
  }

  if (view.kind === 'edit') {
    return (
      <TableWizard
        tableId={view.id}
        onBackToSettings={onBack}
        onCancel={toList}
        onSaved={toList}
      />
    )
  }

  return (
    <TablesList
      mode='manage'
      onBack={onBack}
      onCreate={() => setView({ kind: 'create' })}
      onEdit={(id) => setView({ id, kind: 'edit' })}
    />
  )
}
