import { useLingui } from '@lingui/react/macro'
import { createColumnHelper, useReactTable } from '@tanstack/react-table'
import { useMemo, useRef, useState } from 'react'
import {
  retentionErrorMessage,
  type RetentionPolicy,
} from '@/api/v6/folder/retention'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import DataTable from '@/components/base/data-table/DataTable'
import Divider from '@/components/base/Divider'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import Pagination from '@/components/base/pagination/Pagination'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import showToast from '@/components/base/toast/showToast'
import { AnimateFadeIn } from '@/components/common/animations'
import cn from '@/utils/cn'
import {
  settingsHeaderMeta,
  settingsTableCoreOptions,
  useSettingsTablePagination,
} from '../../helpers/settingsDataTable'
import SettingsSortableDataTable from '../SettingsSortableDataTable'
import useSettingsTableToolbar from '../useSettingsTableToolbar'
import ConditionsCell from './retention/ConditionsCell'
import {
  useDeleteRetentionPolicy,
  useReorderRetentionPolicies,
  useRetentionApprovals,
  useRetentionPolicies,
  useRetentionSources,
  useToggleRetentionPolicy,
} from './retention/queries'
import {
  conditionFieldLabel,
  OPERATOR_OPTIONS,
  systemLabel,
  triggerLabel,
} from './retention/retentionModel'
import {
  ActionBadge,
  ApprovalsSection,
  HistorySection,
  NextRunSection,
  StoredSection,
} from './retention/RetentionSections'

export type FolderRetentionProps = {
  folderName: string
  repositoryId: string
  onAddPolicy: () => void
  onEditPolicy: (policy: RetentionPolicy) => void
}

type Section = 'approvals' | 'history' | 'next-run' | 'policies' | 'stored'

const fail = (error: unknown, fallback: string) =>
  showToast({
    message: retentionErrorMessage(error, fallback),
    variant: 'error',
  })

export default function FolderRetention({
  folderName,
  repositoryId,
  onAddPolicy,
  onEditPolicy,
}: FolderRetentionProps) {
  const { i18n, t } = useLingui()
  const [section, setSection] = useState<Section>('policies')
  const [confirmDeleteId, setConfirmDeleteId] = useState<null | string>(null)

  const policiesQuery = useRetentionPolicies(repositoryId)
  const sourcesQuery = useRetentionSources(repositoryId)
  const approvalsQuery = useRetentionApprovals(repositoryId)
  const policies = useMemo(() => policiesQuery.data ?? [], [policiesQuery.data])
  const pendingCount = approvalsQuery.data?.length ?? 0

  const toggle = useToggleRetentionPolicy(repositoryId)
  const reorder = useReorderRetentionPolicies(repositoryId)
  const remove = useDeleteRetentionPolicy(repositoryId)
  const [isManualReload, setIsManualReload] = useState(false)

  const {
    page,
    pageSize,
    pagination,
    paginationModel,
    onPageChange,
    onPageSizeChange,
    onPaginationChange,
  } = useSettingsTablePagination(10)

  /** Drag-and-drop within the shown page: put that page back into the full run order and save it. */
  const saveOrder = (pageRows: RetentionPolicy[]) => {
    const start = pagination.pageIndex * pagination.pageSize
    const ids = policies.map((p) => p.id)
    ids.splice(start, pageRows.length, ...pageRows.map((p) => p.id))
    reorder.mutate(ids, {
      onError: (e) => fail(e, t`The order could not be saved.`),
    })
  }

  const setEnabled = (policyId: string, isEnabled: boolean) =>
    toggle.mutate(
      { isEnabled, policyId },
      { onError: (e) => fail(e, t`The policy could not be updated.`) },
    )

  const reload = () => {
    setIsManualReload(true)
    void policiesQuery.refetch().finally(() => setIsManualReload(false))
  }

  // Cells read changing values from here, so the column definitions stay the same between
  // renders and a switch or move only redraws the row that changed (no whole-table flash).
  const live = useRef({
    togglingId: '',
    setEnabled,
  })
  live.current = {
    togglingId: toggle.isPending ? (toggle.variables?.policyId ?? '') : '',
    setEnabled,
  }

  const operatorLabel = (op: string) => {
    const option = OPERATOR_OPTIONS.find((o) => o.id === op)
    return (option ? i18n._(option.name) : op).toLowerCase()
  }

  const triggerText = (p: RetentionPolicy) => {
    const source = sourcesQuery.data?.triggerSources.find(
      (s) => s.key === p.triggerSource,
    )
    const label =
      source?.kind === 'field'
        ? triggerLabel(p.triggerSource, sourcesQuery.data?.triggerSources)
        : p.triggerSource.startsWith('system:')
          ? i18n._(systemLabel(p.triggerSource))
          : t`Missing date field`
    return `${label} > ${p.durationValue} ${p.durationUnit}`
  }

  /** What a policy does when no description was written. */
  const behaviour = (p: RetentionPolicy) =>
    p.action === 'no_action'
      ? t`Never changes the document; shields it from rules below`
      : `${
          p.requireApproval || p.action === 'permanent_delete'
            ? t`Needs admin approval`
            : t`Runs without approval`
        }${p.notifyOwner ? `, ${t`notifies owner`}` : ''}`

  // Same column look as the Folder Configuration list: one line per cell, full text on hover.
  const columnHelper = useMemo(() => createColumnHelper<RetentionPolicy>(), [])
  const columns = useMemo(
    () => [
      // The sortable table draws the grip in this column; drag a row to change the run order.
      columnHelper.display({
        header: '',
        id: 'drag',
        maxSize: 40,
        meta: { ...settingsHeaderMeta.center, className: 'px-1 !pl-3' },
        minSize: 40,
        size: 40,
        cell: () => null,
      }),
      columnHelper.display({
        header: t`Order`,
        id: 'order',
        meta: { ...settingsHeaderMeta.start, label: t`Order` },
        minSize: 56,
        size: 72,
        cell: (info) => (
          <span className='text-sm text-[var(--gray-11)]'>
            {pagination.pageIndex * pagination.pageSize + info.row.index + 1}
          </span>
        ),
      }),
      columnHelper.accessor('name', {
        header: t`Policy`,
        id: 'name',
        meta: { ...settingsHeaderMeta.start, label: t`Policy` },
        minSize: 120,
        size: 220,
        cell: (info) => (
          <span className='text-sm font-semibold text-[var(--gray-13)]'>
            {info.getValue()}
            {info.row.original.aiGenerated && (
              <span className='ml-1.5 rounded-[6px] border border-[var(--primary-5)] bg-[var(--primary-2)] px-1 align-middle text-[10px] font-semibold text-[var(--primary-11)]'>
                {t`AI`}
              </span>
            )}
          </span>
        ),
      }),
      columnHelper.accessor((row) => row.description || behaviour(row), {
        header: t`Description`,
        id: 'description',
        meta: { ...settingsHeaderMeta.start, label: t`Description` },
        minSize: 120,
        size: 230,
        cell: (info) => (
          <span className='text-sm text-[var(--gray-12)]'>
            {info.getValue()}
          </span>
        ),
      }),
      // Worked out when the cell draws (not as a cached row value), so the date field's name appears once the
      // folder's fields have loaded instead of staying "Missing date field".
      columnHelper.display({
        header: t`Trigger`,
        id: 'trigger',
        meta: { ...settingsHeaderMeta.start, label: t`Trigger` },
        minSize: 120,
        size: 210,
        cell: (info) => (
          <span className='text-sm text-[var(--gray-12)]'>
            {triggerText(info.row.original)}
          </span>
        ),
      }),
      columnHelper.accessor('action', {
        header: t`Action`,
        id: 'action',
        meta: {
          ...settingsHeaderMeta.start,
          disableEllipsis: true,
          label: t`Action`,
        },
        minSize: 110,
        size: 130,
        cell: (info) => <ActionBadge action={info.getValue()} />,
      }),
      columnHelper.accessor((row) => row, {
        header: t`Conditions`,
        id: 'conditions',
        meta: {
          ...settingsHeaderMeta.start,
          disableEllipsis: true,
          label: t`Conditions`,
        },
        minSize: 140,
        size: 230,
        cell: (info) => {
          const p = info.getValue()
          return (
            <ConditionsCell
              conditions={p.conditions}
              matchType={p.matchType}
              operatorLabel={operatorLabel}
              fieldLabel={(key) =>
                conditionFieldLabel(key, sourcesQuery.data?.conditionFields) ||
                key
              }
            />
          )
        },
      }),
      columnHelper.accessor((row) => row, {
        header: t`Status`,
        id: 'status',
        meta: { ...settingsHeaderMeta.start, label: t`Status` },
        minSize: 130,
        size: 140,
        cell: (info) => {
          const p = info.getValue()
          return (
            <div
              className='flex items-center gap-2'
              onClick={(e) => e.stopPropagation()}
            >
              <InputSwitch
                checked={p.isEnabled}
                disabled={live.current.togglingId === p.id}
                onChange={(v) => live.current.setEnabled(p.id, Boolean(v))}
              />
              {/* Same status pill as the Folder Configuration list. */}
              <span
                className={cn(
                  'inline-flex items-center rounded-[10px] border px-2.5 py-0.5 text-xs font-normal',
                  p.isEnabled
                    ? 'border-[var(--green-5)] bg-[var(--green-3)] text-[var(--green-11)]'
                    : 'border-[var(--gray-4)] bg-[var(--gray-2)] text-[var(--gray-10)]',
                )}
              >
                {p.isEnabled ? t`Active` : t`Off`}
              </span>
            </div>
          )
        },
      }),
      columnHelper.display({
        header: '',
        id: 'actions',
        maxSize: 56,
        minSize: 56,
        size: 56,
        cell: (info) => (
          <div
            className='flex items-center justify-end gap-1'
            onClick={(e) => e.stopPropagation()}
          >
            <Menu
              position='bottom-end'
              width={160}
              withinPortal
              target={
                <IconButton
                  color='gray'
                  icon='lucide:more-horizontal'
                  size='md'
                  variant='ghost'
                />
              }
            >
              <MenuItem
                icon='lucide:pencil'
                label={t`Edit`}
                onClick={() => onEditPolicy(info.row.original)}
              />
              <MenuItem
                className='text-red-11'
                icon='lucide:trash-2'
                iconClass='text-red-11'
                label={t`Delete`}
                onClick={() => setConfirmDeleteId(info.row.original.id)}
              />
            </Menu>
          </div>
        ),
      }),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [columnHelper, t, sourcesQuery.data, pagination],
  )

  const table = useReactTable({
    ...settingsTableCoreOptions,
    ...paginationModel,
    columns,
    data: policies,
    state: { pagination },
    getRowId: (row) => row.id,
    onPaginationChange,
  })

  const { rowSize, onRowSizeChange } = useSettingsTableToolbar({
    isReLoading: isManualReload,
    table,
    onReload: reload,
  })

  const confirming = policies.find((p) => p.id === confirmDeleteId)
  const deletePrompt = (name: string) =>
    t`Delete the policy "${name}"? Documents waiting for approval under it are released.`

  return (
    <div className='flex min-h-0 flex-1 flex-col gap-4'>
      <div className='flex items-center justify-between'>
        <div>
          <h2 className='text-15 font-semibold text-gray-13'>{t`Retention Policies`}</h2>
          <p className='mt-0.5 text-xs text-gray-11'>
            {t`Rules that archive, bin, or permanently delete documents in folder "${folderName}" once they meet your retention criteria, or leave them alone with No Action.`}
          </p>
        </div>
        <Button
          icon='tabler:plus'
          label={t`Create Policy`}
          size='sm'
          onClick={onAddPolicy}
        />
      </div>

      {/* Purple like the Folder Security / Document Security / Retention Policy tabs above. */}
      <Tabs
        color='primary'
        tabClassName='h-13 data-[active]:!font-semibold data-[active]:!text-[var(--primary-9)] data-[active]:[&_svg]:!text-[var(--primary-9)]'
        value={section}
        onChange={(v) => v && setSection(v as Section)}
      >
        <Tab icon='tabler:list-numbers' label={t`Policies`} value='policies' />
        <Tab icon='tabler:player-play' label={t`Next run`} value='next-run' />
        <Tab
          icon='tabler:user-check'
          label={pendingCount ? t`Approvals (${pendingCount})` : t`Approvals`}
          value='approvals'
        />
        <Tab icon='tabler:archive' label={t`Archive & Bin`} value='stored' />
        <Tab icon='tabler:history' label={t`History`} value='history' />
      </Tabs>

      <Divider />

      {section === 'policies' && (
        <div className='mt-1 flex min-h-0 flex-1 flex-col overflow-hidden'>
          <p className='mb-2 text-xs text-gray-10'>
            {t`Rules run top to bottom. Drag a row by its handle to change the order. The first rule that matches a document wins, even when its action is No Action.`}
          </p>

          {confirming && (
            <AnimateFadeIn>
              <div className='mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-4 bg-red-2 px-4 py-3'>
                <span className='text-xs text-red-11'>
                  {deletePrompt(confirming.name)}
                </span>
                <div className='flex items-center gap-2'>
                  <Button
                    color='gray'
                    label={t`Cancel`}
                    size='xs'
                    variant='outline'
                    onClick={() => setConfirmDeleteId(null)}
                  />
                  <Button
                    color='red'
                    label={t`Delete`}
                    loading={remove.isPending}
                    size='xs'
                    onClick={() =>
                      remove.mutate(confirming.id, {
                        onError: (e) =>
                          fail(e, t`The policy could not be deleted.`),
                        onSuccess: () => {
                          setConfirmDeleteId(null)
                          showToast({
                            message: t`Retention policy deleted.`,
                            variant: 'success',
                          })
                        },
                      })
                    }
                  />
                </div>
              </div>
            </AnimateFadeIn>
          )}

          {policiesQuery.isError && (
            <div className='mb-3 rounded-lg border border-red-4 bg-red-2 px-4 py-3 text-xs text-red-11'>
              {retentionErrorMessage(
                policiesQuery.error,
                t`Retention policies could not be loaded.`,
              )}
            </div>
          )}

          {policies.length > 0 ? (
            <div className='min-h-0 flex-1 overflow-hidden'>
              <SettingsSortableDataTable
                disabled={reorder.isPending}
                table={table}
                ellipsis
                fillHeight
                onReorder={saveOrder}
              />
            </div>
          ) : (
            // Empty and first-load states keep the standard table look.
            <div className='min-h-0 flex-1 overflow-hidden rounded-lg border border-[var(--border-default)] bg-surface shadow-2xs'>
              <DataTable
                emptyDescription={t`No retention policies configured yet. Click 'Create Policy' to set up the trigger, action, and conditions.`}
                emptyIcon='tabler:clock-hour-4'
                emptyTitle={t`No Retention Policies`}
                isLoading={policiesQuery.isLoading}
                isReLoading={isManualReload}
                rowSize={rowSize}
                table={table}
                hideActionBar
                hideGrouping
                stickyHeader
                onReload={reload}
                onRowSizeChange={onRowSizeChange}
              />
            </div>
          )}

          <Pagination
            className='mt-4 shrink-0'
            itemLabel={t`Policies`}
            page={page}
            pageSize={pageSize}
            showPageNumbers={false}
            totalItems={policies.length}
            onPageChange={onPageChange}
            onPageSizeChange={onPageSizeChange}
          />
        </div>
      )}

      {section === 'next-run' && <NextRunSection repositoryId={repositoryId} />}
      {section === 'approvals' && (
        <ApprovalsSection repositoryId={repositoryId} />
      )}
      {section === 'stored' && <StoredSection repositoryId={repositoryId} />}
      {section === 'history' && <HistorySection repositoryId={repositoryId} />}
    </div>
  )
}
