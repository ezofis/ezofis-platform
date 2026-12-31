import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'
import type { Column } from '@/components/base/data-table/types'
import {
  type DataTableListItem,
  deleteDataTable,
  getDataTable,
  getDataTableUsage,
  listDataTables,
  listDeletedDataTables,
  purgeDataTable,
  restoreDataTable,
  syncDataTable,
  updateDataTable,
} from '@/api/v6/dataTables'
import Badge from '@/components/base/Badge'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import DataTable from '@/components/base/data-table/DataTable'
import useDataTable from '@/components/base/data-table/hooks/useDataTable'
import useDataTableState from '@/components/base/data-table/hooks/useDataTableState'
import Icon from '@/components/base/icon/Icon'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import { DEFAULT_PAGE_SIZE } from '@/components/base/pagination/constants'
import Pagination from '@/components/base/pagination/Pagination'
import showToast from '@/components/base/toast/showToast'
import CustomFilter from '@/components/common/CustomFilter'
import NewBuilderMenu from '@/components/common/NewBuilderMenu'
import ModuleTemplatesView from '@/components/common/templates/ModuleTemplatesView'
import authUserStore from '@/stores/authUserStore'
import { formatDatetime } from '@/utils/dayjs'
import { isAdminRole } from '@/utils/sessionPermissions'
import SettingsPageHeader from '../SettingsPageHeader'
import RestoreRenameModal from './RestoreRenameModal'
import TableCreate from './TableCreate'
import {
  DATA_TABLES_KEY,
  isSyncedSource,
  SOURCE_META,
  TableSourceBadge,
} from './tableHelpers'
import { tableLinkLines, unlinkTableFromWorkflows } from './tableLinks'
import { isNameTaken } from './tableNames'
import TableTools from './TableTools'
import TableWizard from './TableWizard'

/** A row of the list: a table in use, or a deleted one (Inactive) that can be restored. */
type TableRow = Omit<DataTableListItem, 'sourceType'> & {
  sourceType?: DataTableListItem['sourceType']
  status: 'active' | 'inactive'
}

type View =
  | { id: string; kind: 'edit' }
  | { kind: 'create'; manual?: boolean }
  | { kind: 'list' }

const DELETED_TABLES_KEY = [...DATA_TABLES_KEY, 'deleted'] as const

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
  onCreate?: (manual?: boolean) => void
  onEdit?: (id: string) => void
  onOpen?: (id: string) => void
}) {
  const { i18n, t } = useLingui()
  const queryClient = useQueryClient()
  const isAdmin = isAdminRole(authUserStore((state) => state.session?.role))
  const tablesQuery = useQuery({
    queryFn: listDataTables,
    queryKey: DATA_TABLES_KEY,
  })
  const deletedQuery = useQuery({
    queryFn: listDeletedDataTables,
    queryKey: DELETED_TABLES_KEY,
  })
  const [search, setSearch] = useState('')
  const [sourceFilter, setSourceFilter] = useState('')
  const [accessFilter, setAccessFilter] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE)
  const [deleting, setDeleting] = useState<TableRow | null>(null)

  // What uses the table is looked up when the delete dialog opens.
  const usageQuery = useQuery({
    enabled: Boolean(deleting),
    queryKey: [...DATA_TABLES_KEY, deleting?.id, 'usage'],
    staleTime: 0,
    queryFn: () => getDataTableUsage(deleting!.id),
  })
  const usage = usageQuery.data

  const deleteMutation = useMutation({
    // Workflow steps are unlinked first, so a failure there leaves the table in place. Saving a workflow is for
    // admins: for anyone else the delete works as before.
    mutationFn: async ({ force, id }: { force: boolean; id: string }) => {
      if (isAdmin && usage?.workflows.length)
        await unlinkTableFromWorkflows(
          id,
          usage.workflows.map((w) => w.workflowId),
        )
      return deleteDataTable(id, force)
    },
    onError: (error) =>
      showToast({
        message:
          error instanceof Error ? error.message : t`Could not delete table`,
        variant: 'error',
      }),
    onSuccess: () => {
      showToast({
        message: t`Table deleted. It stays in the list as Inactive until you restore it.`,
        variant: 'success',
      })
      setDeleting(null)
      void queryClient.invalidateQueries({ queryKey: DATA_TABLES_KEY })
    },
  })

  const [purging, setPurging] = useState<TableRow | null>(null)
  const purgeMutation = useMutation({
    mutationFn: (id: string) => purgeDataTable(id),
    onError: (error) =>
      showToast({
        message:
          error instanceof Error ? error.message : t`Could not delete table`,
        variant: 'error',
      }),
    onSuccess: () => {
      showToast({
        message: t`Table permanently deleted.`,
        variant: 'success',
      })
      setPurging(null)
      void queryClient.invalidateQueries({ queryKey: DATA_TABLES_KEY })
    },
  })

  // A deleted table whose name is in use again comes back under a new one.
  const [renaming, setRenaming] = useState<TableRow | null>(null)
  const restoreMutation = useMutation({
    mutationFn: async ({ id, name }: { id: string; name?: string }) => {
      const restored = await restoreDataTable(id)
      if (!name) return restored
      const current = await getDataTable(id)
      return updateDataTable(id, {
        access: current.access,
        columns: current.columns,
        description: current.description || '',
        name,
        source: current.source,
      })
    },
    onError: (error) =>
      showToast({
        message:
          error instanceof Error
            ? error.message
            : t`Could not restore the table.`,
        variant: 'error',
      }),
    // A failed rename leaves the table restored, so the list is read again either way.
    onSettled: () => {
      setRenaming(null)
      void queryClient.invalidateQueries({ queryKey: DATA_TABLES_KEY })
    },
    onSuccess: () =>
      showToast({ message: t`Table restored`, variant: 'success' }),
  })
  const restore = (row: TableRow) =>
    isNameTaken(tablesQuery.data || [], row.name)
      ? setRenaming(row)
      : restoreMutation.mutate({ id: row.id })

  // Sync icon next to Entries: pulls the connector's latest data into the table.
  const [syncingId, setSyncingId] = useState<null | string>(null)
  const handleSync = async (row: TableRow) => {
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
    const active: TableRow[] = (tablesQuery.data || []).map((item) => ({
      ...item,
      status: 'active',
    }))
    const inactive: TableRow[] = (deletedQuery.data || []).map((item) => ({
      columnCount: 0,
      createdByName: null,
      description: item.description,
      id: item.id,
      lastSyncedAtUtc: null,
      modifiedAtUtc: item.deletedAtUtc,
      modifiedByName: item.deletedByName,
      name: item.name,
      // Only tables the person manages come back from the deleted list.
      permissions: {
        canAdd: false,
        canDelete: false,
        canEdit: false,
        canManage: true,
        canView: true,
      },
      rowCount: item.rowCount,
      status: 'inactive',
    }))
    return [...active, ...inactive].filter((item) => {
      if (sourceFilter && item.sourceType !== sourceFilter) return false
      if (accessFilter === 'manage' && !item.permissions.canManage) return false
      if (accessFilter === 'shared' && item.permissions.canManage) return false
      if (!query) return true
      return (
        item.name.toLowerCase().includes(query) ||
        (item.description || '').toLowerCase().includes(query)
      )
    })
  }, [accessFilter, deletedQuery.data, search, sourceFilter, tablesQuery.data])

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

  const actionsMenu = (row: TableRow) =>
    row.permissions.canManage && (onEdit || row.status === 'inactive') ? (
      <Menu
        position='bottom-end'
        width={180}
        target={
          mode === 'use' && row.status === 'active' ? (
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
        {row.status === 'inactive' ? (
          <>
            <MenuItem
              icon='lucide:rotate-ccw'
              label={t`Restore`}
              onClick={() => restore(row)}
            />
            <MenuItem
              icon='lucide:trash-2'
              iconClass='text-red-11'
              label={t`Delete permanently`}
              onClick={() => setPurging(row)}
            />
          </>
        ) : (
          <>
            <MenuItem
              icon='lucide:pencil'
              label={t`Edit`}
              onClick={() => onEdit?.(row.id)}
            />
            <MenuItem
              icon='lucide:trash-2'
              iconClass='text-red-11'
              label={t`Delete`}
              onClick={() => setDeleting(row)}
            />
          </>
        )}
      </Menu>
    ) : null

  const columns: Column[] = useMemo(() => {
    const list: Column[] = [
      {
        className: 'font-medium text-gray-12',
        id: 'name',
        label: t`Name`,
        size: 200,
        renderCell: (row: TableRow) =>
          row.status === 'inactive' ? (
            <div className='flex min-w-0 items-center gap-2 text-gray-10'>
              <Icon className='size-4 shrink-0' name='lucide:table-2' />
              <span className='truncate'>{row.name}</span>
            </div>
          ) : (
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
                name={
                  (row.sourceType && SOURCE_META[row.sourceType]?.icon) ||
                  'lucide:table-2'
                }
              />
              <span className='truncate underline-offset-2 group-hover:underline'>
                {row.name}
              </span>
            </button>
          ),
      },
      {
        id: 'status',
        label: t`Status`,
        minSize: 96,
        size: 96,
        exportValue: (row: TableRow) =>
          row.status === 'active' ? t`Active` : t`Inactive`,
        renderCell: (row: TableRow) =>
          row.status === 'active' ? (
            <Badge color='green' label={t`Active`} />
          ) : (
            <Badge color='gray' label={t`Inactive`} />
          ),
      },
      {
        id: 'description',
        label: t`Description`,
        size: 150,
        renderCell: (row: TableRow) => (
          <span className='block truncate' title={row.description || ''}>
            {row.description || '-'}
          </span>
        ),
      },
      {
        id: 'sourceType',
        label: t`Source Type`,
        minSize: 130,
        size: 130,
        renderCell: (row: TableRow) =>
          row.sourceType ? <TableSourceBadge type={row.sourceType} /> : '-',
      },
      {
        id: 'rowCount',
        label: t`Rows`,
        minSize: 96,
        size: 96,
        renderCell: (row: TableRow) => i18n.number(row.rowCount ?? 0),
      },
      {
        id: 'lastSyncedAtUtc',
        label: t`Last Synced`,
        minSize: 170,
        size: 170,
        renderCell: (row: TableRow) =>
          row.sourceType &&
          isSyncedSource(row.sourceType) &&
          row.lastSyncedAtUtc
            ? formatDatetime(row.lastSyncedAtUtc, 'datetime')
            : '-',
      },
      {
        id: 'modifiedAtUtc',
        label: t`Modified At`,
        minSize: 170,
        size: 170,
        renderCell: (row: TableRow) =>
          formatDatetime(row.modifiedAtUtc, 'datetime'),
      },
      {
        id: 'modifiedByName',
        label: t`Modified By`,
        minSize: 130,
        size: 130,
        renderCell: (row: TableRow) => row.modifiedByName || '-',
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
        renderCell: (row: TableRow) =>
          mode === 'use' && row.status === 'active' ? (
            <div className='flex items-center justify-end gap-1.5'>
              {row.sourceType && isSyncedSource(row.sourceType) ? (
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
            <div
              className={
                mode === 'use'
                  ? 'flex items-center justify-end pr-2'
                  : 'flex items-center justify-center'
              }
            >
              {actionsMenu(row)}
            </div>
          ),
      },
    ]
    // No up/down column menu in this list; the Sort and Columns buttons above cover it.
    return list.map((column) => ({ ...column, showMenu: false }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [i18n, mode, onEdit, onOpen, syncingId, t])

  // The Name column stays in place while the rest scrolls sideways.
  const state = useDataTableState({
    initialPinState: { left: ['name'] },
    storageKey: 'ezofis_settings_data_tables_state_v3',
  })
  const { setPinState } = state
  useEffect(() => {
    setPinState((prev) =>
      prev.left?.includes('name')
        ? prev
        : { ...prev, left: [...(prev.left || []), 'name'] },
    )
  }, [setPinState])
  // Each column is as wide as its longest value (or its title), up to a limit; a very long value is cut with "…".
  // A table wider than the window scrolls sideways.
  const sizedColumns = useMemo(() => {
    const CHAR = 7.4
    const text = (row: TableRow, id: string): string => {
      switch (id) {
        case 'description':
          return row.description || '-'
        case 'lastSyncedAtUtc':
          return row.sourceType &&
            isSyncedSource(row.sourceType) &&
            row.lastSyncedAtUtc
            ? formatDatetime(row.lastSyncedAtUtc, 'datetime')
            : '-'
        case 'modifiedAtUtc':
          return formatDatetime(row.modifiedAtUtc, 'datetime')
        case 'modifiedByName':
          return row.modifiedByName || '-'
        case 'name':
          return row.name
        case 'rowCount':
          return i18n.number(row.rowCount ?? 0)
        case 'sourceType':
          return row.sourceType
            ? i18n._(SOURCE_META[row.sourceType].label)
            : '-'
        case 'status':
          return t`Inactive`
        default:
          return ''
      }
    }
    // Space around the text: cell padding, plus the icon / badge padding / sort icon where a column has one.
    const extra: Record<string, number> = {
      description: 32,
      lastSyncedAtUtc: 32,
      modifiedAtUtc: 32,
      modifiedByName: 32,
      name: 24 + 16 + 8 + 16,
      rowCount: 32,
      sourceType: 32 + 16,
      status: 32 + 16,
    }
    const max: Record<string, number> = { description: 360, name: 360 }
    return columns.map((column) => {
      if (column.id === 'actions' || !(column.id in extra)) return column
      const longest = filtered.reduce(
        (widest, row) => Math.max(widest, text(row, column.id).length),
        0,
      )
      // The title also has the sort icon next to it.
      const header = String(column.label).length * CHAR + 32 + 24
      const width = Math.ceil(
        Math.min(
          // Below this a short title ("Rows") is cut off by its sort icon.
          Math.max(longest * CHAR + extra[column.id], header, 104),
          max[column.id] ?? 260,
        ),
      )
      return { ...column, minSize: width, size: width }
    })
  }, [columns, filtered, i18n, t])

  const { table } = useDataTable({
    columns: sizedColumns,
    enableRowSelection: false,
    rows,
    state,
  })

  const deletingName = deleting?.name ?? ''
  const purgingName = purging?.name ?? ''
  const purgingRows = purging?.rowCount ?? 0
  const usedBy = usage?.inUse
    ? tableLinkLines(usage, {
        agents: t`Agents`,
        forms: t`Forms`,
        workflows: t`Workflows`,
      }) || usage.summary
    : ''
  const unlinks = isAdmin && Boolean(usage?.workflows.length)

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
        <div className='mb-4'>
          <CustomFilter
            searchPlaceholder={t`Search tables...`}
            searchQuery={search}
            showReset={Boolean(search || sourceFilter || accessFilter)}
            activeFilters={{
              ...(sourceFilter ? { source: sourceFilter } : {}),
              ...(accessFilter ? { access: accessFilter } : {}),
            }}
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
                <TableTools
                  exportName='tables'
                  isRefreshing={tablesQuery.isFetching}
                  loadAllRows={async () => filtered}
                  refreshLabel={t`Refresh`}
                  table={table}
                  simple
                  onRefresh={() => {
                    void tablesQuery.refetch()
                    void deletedQuery.refetch()
                  }}
                />
                {onCreate ? (
                  <NewBuilderMenu
                    target={
                      <IconButton
                        ariaLabel={t`New Table`}
                        color='primary'
                        icon='lucide:plus'
                        size='md'
                        tooltip={t`New Table`}
                        variant='solid'
                      />
                    }
                    onAi={() => onCreate()}
                    onManual={() => onCreate(true)}
                  />
                ) : null}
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
              rowSize='default'
              stickyHeader={true}
              table={table}
              emptyDescription={
                onCreate
                  ? t`Add rows by hand or sync them from a connection, then use them in your forms.`
                  : t`No tables are shared with you yet.`
              }
              onEmptyPrimaryAction={onCreate ? () => onCreate() : undefined}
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

      {renaming ? (
        <RestoreRenameModal
          isSaving={restoreMutation.isPending}
          name={renaming.name}
          tables={tablesQuery.data || []}
          onCancel={() => setRenaming(null)}
          onRestore={(name) =>
            restoreMutation.mutate({ id: renaming.id, name })
          }
        />
      ) : null}
      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Delete permanently`}
        description={t`"${purgingName}" and its rows (${purgingRows}) will be removed for good. This cannot be undone, and the table cannot be restored.`}
        isConfirming={purgeMutation.isPending}
        opened={Boolean(purging)}
        title={t`Delete permanently`}
        variant='danger'
        onCancel={() => setPurging(null)}
        onConfirm={() => purging && purgeMutation.mutate(purging.id)}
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
            ? unlinks
              ? t`"${deletingName}" is linked in:\n${usedBy}\n\nDeleting it removes the link from these workflow steps. Forms and agents will stop finding it. You can restore the table from this list, but you will need to link it again.`
              : t`"${deletingName}" is linked in:\n${usedBy}\n\nThey will stop finding it if you delete it. Its rows are kept and you can restore it from this list.`
            : t`Delete "${deletingName}" and all of its rows? Forms that look up values from it will stop finding them. You can restore it from this list.`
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

  if (view.kind === 'create' && view.manual) {
    return (
      <TableWizard
        onBackToSettings={onBack}
        onCancel={toList}
        onSaved={toList}
      />
    )
  }

  if (view.kind === 'create') {
    return (
      <TableCreate
        startManual={view.manual}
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
    <ModuleTemplatesView
      module='tables'
      padded
      onNew={{
        ai: () => setView({ kind: 'create' }),
        manual: () => setView({ kind: 'create', manual: true }),
      }}
      onOpenCopy={(id) => setView({ id, kind: 'edit' })}
    >
      <TablesList
        mode='manage'
        onBack={onBack}
        onCreate={(manual) => setView({ kind: 'create', manual })}
        onEdit={(id) => setView({ id, kind: 'edit' })}
      />
    </ModuleTemplatesView>
  )
}
