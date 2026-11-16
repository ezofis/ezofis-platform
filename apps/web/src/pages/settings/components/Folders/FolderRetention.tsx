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
import Icon from '@/components/base/icon/Icon'
import InputSwitch from '@/components/base/inputs/InputSwitch'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import showToast from '@/components/base/toast/showToast'
import Tooltip from '@/components/base/Tooltip'
import { AnimateFadeIn } from '@/components/common/animations'
import cn from '@/utils/cn'
import {
  settingsHeaderMeta,
  settingsTableCoreOptions,
} from '../../helpers/settingsDataTable'
import SettingsSortableDataTable from '../SettingsSortableDataTable'
import useSettingsTableToolbar from '../useSettingsTableToolbar'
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

  /** Drag-and-drop: save the new run order (the list updates at once). */
  const saveOrder = (next: RetentionPolicy[]) =>
    reorder.mutate(
      next.map((p) => p.id),
      { onError: (e) => fail(e, t`The order could not be saved.`) },
    )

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
        meta: settingsHeaderMeta.start,
        size: 64,
        cell: (info) => (
          <span className='inline-flex size-6 items-center justify-center rounded-md border border-gray-3 bg-gray-2 text-xs font-semibold text-gray-11'>
            {info.row.index + 1}
          </span>
        ),
      }),
      columnHelper.accessor((row) => row, {
        header: t`Policy`,
        id: 'name',
        cell: (info) => {
          const p = info.getValue()
          return (
            <div className='flex flex-col gap-0.5 py-1'>
              <span className='text-xs font-semibold text-gray-13'>
                {p.name}
              </span>
              <span className='max-w-md truncate text-[11px] text-gray-10'>
                {p.action === 'no_action'
                  ? t`Never changes the document; shields it from rules below`
                  : p.requireApproval || p.action === 'permanent_delete'
                    ? t`Needs admin approval`
                    : t`Runs without approval`}
                {p.notifyOwner && p.action !== 'no_action'
                  ? `, ${t`notifies owner`}`
                  : ''}
              </span>
            </div>
          )
        },
      }),
      columnHelper.accessor((row) => row, {
        header: t`Trigger`,
        id: 'trigger',
        cell: (info) => (
          // Wraps onto a second line in a narrow pane instead of being cut off.
          <div className='flex min-w-[110px] items-start gap-1.5 py-1'>
            <Icon
              className='mt-px size-4 shrink-0 text-gray-11'
              name='tabler:clock-hour-4'
            />
            <span className='text-xs leading-snug font-semibold whitespace-normal text-gray-13'>
              {triggerText(info.getValue())}
            </span>
          </div>
        ),
      }),
      columnHelper.accessor('action', {
        header: t`Action`,
        id: 'action',
        cell: (info) => <ActionBadge action={info.getValue()} />,
      }),
      columnHelper.accessor((row) => row, {
        header: t`Conditions`,
        id: 'conditions',
        cell: (info) => {
          const p = info.getValue()
          const lines = p.conditions.map(
            (c) =>
              `${conditionFieldLabel(c.field, sourcesQuery.data?.conditionFields) || c.field} ${operatorLabel(c.op)} ${c.value}`,
          )
          const moreCount = lines.length - 1
          const matchLabel = p.matchType === 'any' ? t`Any of` : t`All of`
          const summary = (
            <div className='flex flex-col gap-0.5 py-1'>
              <span className='inline-flex items-center gap-1.5 text-xs font-semibold text-gray-13'>
                <Icon
                  className='size-4 shrink-0 text-gray-11'
                  name='tabler:square-check'
                />
                {lines.length}
                {lines.length > 0 && (
                  <span className='font-medium text-gray-10'>
                    · {matchLabel}
                  </span>
                )}
              </span>
              {lines.length > 0 && (
                <span className='flex max-w-[220px] flex-wrap items-center gap-1 text-[11px] text-gray-10'>
                  <span className='truncate'>{lines[0]}</span>
                  {moreCount > 0 && (
                    <span className='shrink-0 rounded border border-gray-3 bg-gray-2 px-1 font-semibold text-gray-11'>
                      {t`+${moreCount} more`}
                    </span>
                  )}
                </span>
              )}
            </div>
          )
          // Long lists stay compact in the row; hovering shows every condition.
          return lines.length > 1 ? (
            <Tooltip
              color='white'
              content={`${matchLabel}: ${lines.join(' • ')}`}
              position='bottom-start'
              width={300}
            >
              {summary}
            </Tooltip>
          ) : (
            summary
          )
        },
      }),
      columnHelper.accessor((row) => row, {
        header: t`Status`,
        id: 'status',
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
                  'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold',
                  p.isEnabled
                    ? 'border-green-3 bg-green-2 text-green-11'
                    : 'border-gray-3 bg-gray-2 text-gray-10',
                )}
              >
                <Icon
                  className={cn(
                    'size-3.5',
                    p.isEnabled ? 'text-green-9' : 'text-gray-9',
                  )}
                  name={
                    p.isEnabled ? 'tabler:circle-check' : 'tabler:circle-off'
                  }
                />
                {p.isEnabled ? t`Active` : t`Off`}
              </span>
            </div>
          )
        },
      }),
      columnHelper.display({
        header: '',
        id: 'actions',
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
    [columnHelper, t, sourcesQuery.data],
  )

  // No paging: every policy is on screen so any row can be dragged to any place.
  const table = useReactTable({
    ...settingsTableCoreOptions,
    columns,
    data: policies,
    getRowId: (row) => row.id,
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
            {t`Rules that hide, bin, or permanently delete documents in folder "${folderName}" once they meet your retention criteria, or leave them alone with No Action.`}
          </p>
        </div>
        <Button
          icon='tabler:plus'
          label={t`Create Policy`}
          size='sm'
          onClick={onAddPolicy}
        />
      </div>

      <Tabs value={section} onChange={(v) => v && setSection(v as Section)}>
        <Tab icon='tabler:list-numbers' label={t`Policies`} value='policies' />
        <Tab icon='tabler:player-play' label={t`Next run`} value='next-run' />
        <Tab
          icon='tabler:user-check'
          label={pendingCount ? t`Approvals (${pendingCount})` : t`Approvals`}
          value='approvals'
        />
        <Tab icon='tabler:archive' label={t`Hidden & Bin`} value='stored' />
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
            <div className='min-h-0 flex-1 overflow-y-auto'>
              <SettingsSortableDataTable
                disabled={reorder.isPending}
                table={table}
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
