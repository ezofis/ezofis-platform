import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createColumnHelper, useReactTable } from '@tanstack/react-table'
import { MoreHorizontal } from 'lucide-react'
import { useMemo, useState } from 'react'
import {
  type AgentModel,
  agentModelError,
  agentModelProviders,
  agentModelsApi,
  agentModelsKey,
} from '@/api/v6/agentModels'
import Badge from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import TableExport from '@/components/base/data-table/actions/TableExport'
import TableSearch from '@/components/base/data-table/actions/TableSearch'
import DataTable from '@/components/base/data-table/DataTable'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import Pagination from '@/components/base/pagination/Pagination'
import showToast from '@/components/base/toast/showToast'
import CustomFilter from '@/components/common/CustomFilter'
import { parseFilterValues } from '@/utils/filterUtils'
import {
  settingsHeaderMeta,
  settingsTableCoreOptions,
  useSettingsTablePagination,
  useSettingsTableSearch,
} from '../helpers/settingsDataTable'
import AgentModelWizard from './AgentModelWizard'
import AgentProviderPicker, { type ProviderPreset } from './AgentProviderPicker'
import SettingsPageHeader from './SettingsPageHeader'
import useSettingsTableToolbar from './useSettingsTableToolbar'

const column = createColumnHelper<AgentModel>()

/** Settings → AI Models: the account's own models (administrators only). */
export default function AgentOwnModels({ onBack }: { onBack: () => void }) {
  const { t } = useLingui()
  const client = useQueryClient()
  const models = useQuery({
    queryFn: agentModelsApi.list,
    queryKey: agentModelsKey,
    retry: false,
  })
  const [editing, setEditing] = useState<AgentModel | 'new' | null>(null)
  const [deleting, setDeleting] = useState<AgentModel | null>(null)
  const [picking, setPicking] = useState(false)
  const [preset, setPreset] = useState<ProviderPreset>()

  const refresh = () => client.invalidateQueries({ queryKey: agentModelsKey })
  const failed = (e: unknown) =>
    showToast({
      message: agentModelError(e) ?? t`That did not work. Try again.`,
      variant: 'error',
    })

  const [results, setResults] = useState<
    Record<string, { error: null | string; ok: boolean }>
  >({})
  const test = useMutation({
    mutationFn: (model: AgentModel) => agentModelsApi.test(model.id),
    onError: failed,
    onSuccess: (result, model) => {
      setResults((r) => ({ ...r, [model.id]: result }))
      void refresh()
    },
  })
  const toggle = useMutation({
    mutationFn: (v: { enabled: boolean; model: AgentModel }) =>
      agentModelsApi.update(v.model.id, { enabled: v.enabled }),
    onError: failed,
    onSuccess: () => void refresh(),
  })
  const setDefault = useMutation({
    mutationFn: (model: AgentModel) =>
      model.is_default
        ? agentModelsApi.clearDefault()
        : agentModelsApi.makeDefault(model.id),
    onError: failed,
    onSuccess: () => void refresh(),
  })
  const remove = useMutation({
    mutationFn: (model: AgentModel) => agentModelsApi.remove(model.id),
    onError: failed,
    onSuccess: () => {
      setDeleting(null)
      void refresh()
    },
  })

  const [filters, setFilters] = useState<Record<string, string>>({})
  const providerFilter = parseFilterValues(filters.provider ?? '')
  const statusFilter = parseFilterValues(filters.status ?? '')
  // Rows and columns keep their identity between renders, so the table does not rebuild its cells under an open menu.
  const rows = useMemo(
    () =>
      (models.data ?? []).filter(
        (m) =>
          (!providerFilter.length || providerFilter.includes(m.provider)) &&
          (!statusFilter.length ||
            statusFilter.includes(m.enabled ? 'enabled' : 'disabled')),
      ),
    [models.data, filters],
  )

  const columns = useMemo(() => {
    // The service's error can carry a whole web page; say only what an administrator can act on.
    const failureText = (error: null | string | undefined) => {
      const status = error?.match(/APIStatusError\((\d{3})\)/)?.[1]
      if (status)
        return t`The service answered with error ${status}. Check the address, model name and key.`
      const short = error?.split('<')[0].trim()
      return short && short.length <= 120
        ? short
        : t`Could not connect. Check the address, model name and key.`
    }
    const testCell = (model: AgentModel) => {
      const result = results[model.id]
      const passed = result ? result.ok : model.last_test_ok
      const failure = result ? failureText(result.error) : t`Test failed`
      return (
        <Button
          color='gray'
          label={t`Test connection`}
          loading={test.isPending && test.variables?.id === model.id}
          size='sm'
          suffixIconClass={passed ? 'text-green-11' : 'text-red-11'}
          title={passed === true ? t`Success` : passed === false ? failure : ''}
          variant='outline'
          suffixIcon={
            passed === true
              ? 'lucide:circle-check'
              : passed === false
                ? 'lucide:circle-x'
                : undefined
          }
          onClick={() => test.mutate(model)}
        />
      )
    }

    return [
      column.accessor((m) => `${m.label} ${m.deployment}`, {
        enableSorting: false,
        header: t`Model`,
        id: 'model',
        meta: { ...settingsHeaderMeta.start, label: t`Model` },
        size: 200,
        cell: ({ row }) => (
          <button
            className='max-w-full text-left'
            type='button'
            onClick={() => setEditing(row.original)}
          >
            <div className='truncate font-semibold text-[var(--gray-13)] hover:underline'>
              {row.original.label}
            </div>
            <div className='truncate text-12 text-gray-10'>
              {agentModelProviders.find(
                (p) => p.value === row.original.provider,
              )?.name ?? row.original.provider}
              {' · '}
              {row.original.deployment}
            </div>
          </button>
        ),
      }),
      column.accessor('endpoint', {
        enableSorting: false,
        header: t`Address`,
        meta: { ...settingsHeaderMeta.start, label: t`Address` },
        size: 170,
      }),
      column.accessor((m) => m.key_hint ?? '—', {
        enableSorting: false,
        header: t`API key`,
        id: 'key',
        meta: { ...settingsHeaderMeta.start, label: t`API key` },
        size: 100,
      }),
      column.display({
        enableSorting: false,
        header: t`Enabled`,
        id: 'enabled',
        meta: {
          ...settingsHeaderMeta.start,
          disableEllipsis: true,
          label: t`Enabled`,
        },
        size: 80,
        cell: ({ row }) => (
          <InputSwitch
            aria-label={t`Enabled`}
            checked={row.original.enabled}
            disabled={toggle.isPending}
            onChange={(enabled) =>
              toggle.mutate({ enabled, model: row.original })
            }
          />
        ),
      }),
      column.display({
        enableSorting: false,
        header: t`Connection`,
        id: 'connection',
        meta: {
          ...settingsHeaderMeta.start,
          disableEllipsis: true,
          label: t`Connection`,
        },
        size: 170,
        cell: ({ row }) => testCell(row.original),
      }),
      column.display({
        enableSorting: false,
        header: t`Default`,
        id: 'default',
        meta: {
          ...settingsHeaderMeta.start,
          disableEllipsis: true,
          label: t`Default`,
        },
        size: 140,
        cell: ({ row }) =>
          row.original.is_default ? (
            <Badge color='violet' label={t`Default`} />
          ) : (
            <Button
              color='gray'
              disabled={setDefault.isPending || !row.original.enabled}
              label={t`Use as default`}
              size='sm'
              variant='ghost'
              onClick={() => setDefault.mutate(row.original)}
            />
          ),
      }),
      column.display({
        enableResizing: false,
        enableSorting: false,
        header: '',
        id: 'actions',
        meta: settingsHeaderMeta.end,
        minSize: 56,
        size: 56,
        cell: ({ row }) => (
          <div className='flex justify-end'>
            <Menu
              position='bottom-end'
              width={200}
              withinPortal
              target={
                <button
                  aria-label={t`More actions`}
                  className='rounded-lg p-2 text-[var(--gray-13)] transition hover:bg-[var(--gray-2)]'
                  type='button'
                >
                  <MoreHorizontal size={20} />
                </button>
              }
            >
              <MenuItem
                icon='lucide:pencil'
                label={t`Edit`}
                onClick={() => setEditing(row.original)}
              />
              {row.original.is_default && (
                <MenuItem
                  icon='lucide:circle-off'
                  label={t`Stop using as default`}
                  onClick={() => setDefault.mutate(row.original)}
                />
              )}
              <MenuItem
                className='text-red-11'
                icon='lucide:trash-2'
                iconClass='text-red-11'
                label={t`Delete`}
                onClick={() => setDeleting(row.original)}
              />
            </Menu>
          </div>
        ),
      }),
    ]
  }, [
    results,
    setDefault.isPending,
    t,
    test.isPending,
    test.variables,
    toggle.isPending,
  ])

  const tableSearchOptions = useSettingsTableSearch('ezofis_ai_models_state')
  const {
    page,
    pageSize,
    pagination,
    paginationModel,
    onPageChange,
    onPageSizeChange,
    onPaginationChange,
  } = useSettingsTablePagination()
  const table = useReactTable({
    ...settingsTableCoreOptions,
    ...tableSearchOptions,
    ...paginationModel,
    columns,
    data: rows,
    state: { ...tableSearchOptions.state, pagination },
    getRowId: (m: AgentModel) => m.id,
    onPaginationChange,
  })
  const { rowSize, onRowSizeChange } = useSettingsTableToolbar({
    isReLoading: models.isFetching,
    table,
    onReload: () => void models.refetch(),
  })

  if (editing) {
    return (
      <AgentModelWizard
        model={editing === 'new' ? null : editing}
        preset={editing === 'new' ? preset : undefined}
        onBackToSettings={onBack}
        onCancel={() => setEditing(null)}
        onChooseProvider={
          editing === 'new' ? () => setEditing(null) : undefined
        }
        onSaved={(saved) => {
          setEditing(null)
          setPicking(false)
          void refresh()
          // Check the connection straight away; the result shows in the model's row.
          const model = saved as AgentModel | undefined
          if (model?.id) test.mutate(model)
        }}
      />
    )
  }

  if (picking) {
    return (
      <main className='flex h-full min-h-0 flex-col overflow-hidden bg-[var(--surface)]'>
        <SettingsPageHeader title={t`AI Models`} onBack={onBack} />
        <AgentProviderPicker
          models={models.data ?? []}
          onBack={() => setPicking(false)}
          onSelect={(chosen) => {
            setPreset(chosen)
            setEditing('new')
          }}
        />
      </main>
    )
  }

  return (
    <main className='flex h-full min-h-0 flex-col overflow-hidden bg-[var(--surface)]'>
      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Delete`}
        description={t`The model and its saved key are removed. If it is the default, agents go back to the EZOFIS models.`}
        isConfirming={remove.isPending}
        opened={deleting != null}
        title={t`Delete this model?`}
        variant='danger'
        onCancel={() => setDeleting(null)}
        onConfirm={() => deleting && remove.mutate(deleting)}
      />
      <section className='flex min-h-0 flex-1 flex-col overflow-hidden'>
        <SettingsPageHeader
          description={t`Connect your own AI service. Agents run on the model you mark as default; with no default they use the EZOFIS models.`}
          title={t`AI Models`}
          onBack={onBack}
        />

        <div className='flex min-h-0 flex-1 flex-col gap-4 overflow-hidden px-4 py-4'>
          {models.isError ? (
            <div className='flex items-center gap-2 text-13 text-gray-11'>
              <span>{t`Could not load your models.`}</span>
              <Button
                color='gray'
                label={t`Try again`}
                size='xs'
                variant='outline'
                onClick={() => void models.refetch()}
              />
            </div>
          ) : (
            <>
              <CustomFilter
                activeFilters={filters}
                customSearchComponent={<TableSearch table={table} />}
                actionButtons={[
                  {
                    color: 'gray',
                    disabled: models.isLoading,
                    icon: 'tabler:refresh',
                    id: 'refresh',
                    isIconButton: true,
                    tooltip: t`Refresh`,
                    variant: 'outline',
                    onClick: () => void models.refetch(),
                  },
                ]}
                addButton={{
                  tooltip: t`Add Model`,
                  onClick: () => setPicking(true),
                }}
                filters={[
                  {
                    id: 'provider',
                    label: t`Provider`,
                    options: agentModelProviders.map((p) => ({
                      label: p.name,
                      value: p.value,
                    })),
                  },
                  {
                    id: 'status',
                    label: t`Status`,
                    options: [
                      { label: t`Enabled`, value: 'enabled' },
                      { label: t`Disabled`, value: 'disabled' },
                    ],
                  },
                ]}
                showReset={
                  Object.values(filters).some(Boolean) ||
                  !!tableSearchOptions.state.globalFilter?.value
                }
                trailingActions={
                  <TableExport fileName='ai-models' table={table} />
                }
                onFilterChange={(id, value) => {
                  setFilters((f) => ({ ...f, [id]: value }))
                  onPageChange(1)
                }}
                onReset={() => {
                  setFilters({})
                  tableSearchOptions.onGlobalFilterChange({
                    id: '',
                    value: '',
                  })
                }}
              />
              <div className='flex min-h-0 flex-1 flex-col overflow-hidden'>
                <div className='min-h-0 flex-1 overflow-hidden'>
                  <DataTable
                    emptyDescription={t`Add a model to run agents on your own AI service. Until then they use the EZOFIS models.`}
                    emptyIcon='lucide:bot'
                    emptyTitle={t`No models yet`}
                    isLoading={models.isLoading}
                    isReLoading={models.isFetching}
                    pageSize={pageSize}
                    rowSize={rowSize}
                    table={table}
                    hideActionBar
                    hideGrouping
                    stickyHeader
                    onReload={() => void models.refetch()}
                    onRowSizeChange={onRowSizeChange}
                  />
                </div>
                <Pagination
                  className='mt-4 shrink-0'
                  itemLabel={t`Models`}
                  page={page}
                  pageSize={pageSize}
                  showPageNumbers={false}
                  totalItems={table.getFilteredRowModel().rows.length}
                  onPageChange={onPageChange}
                  onPageSizeChange={onPageSizeChange}
                />
              </div>
            </>
          )}
        </div>
      </section>
    </main>
  )
}
