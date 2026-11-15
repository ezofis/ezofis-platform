import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import {
  createColumnHelper,
  getFilteredRowModel,
  useReactTable,
} from '@tanstack/react-table'
import { type ReactNode, useMemo, useRef, useState } from 'react'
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
import Pagination from '@/components/base/pagination/Pagination'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import showToast from '@/components/base/toast/showToast'
import Tooltip from '@/components/base/Tooltip'
import { AnimateFadeIn } from '@/components/common/animations'
import cn from '@/utils/cn'
import {
  settingsTableCoreOptions,
  useSettingsTablePagination,
} from '../../helpers/settingsDataTable'
import useSettingsTableToolbar from '../useSettingsTableToolbar'
import {
  useDecideRetentionApproval,
  useDeleteRetentionPolicy,
  useReorderRetentionPolicies,
  useRetentionApprovals,
  useRetentionAudit,
  useRetentionItemAction,
  useRetentionPolicies,
  useRetentionPreview,
  useRetentionSources,
  useRetentionStoredItems,
  useToggleRetentionPolicy,
} from './retention/queries'
import {
  actionMeta,
  conditionFieldLabel,
  OPERATOR_OPTIONS,
  OUTCOME_LABELS,
  systemLabel,
  triggerLabel,
} from './retention/retentionModel'

export type FolderRetentionProps = {
  folderName: string
  repositoryId: string
  onAddPolicy: () => void
  onEditPolicy: (policy: RetentionPolicy) => void
}

type Section = 'approvals' | 'history' | 'next-run' | 'policies' | 'stored'

const badgeOf = (color: string) =>
  ACTION_BADGE_CLASS[color] ?? ACTION_BADGE_CLASS.gray

/** Same badge pattern as the Folder Security tables (border -3, background -2, text -11, icon -9). */
const ACTION_BADGE_CLASS: Record<string, { badge: string; icon: string }> = {
  gray: { badge: 'border-gray-3 bg-gray-2 text-gray-11', icon: 'text-gray-9' },
  orange: {
    badge: 'border-orange-3 bg-orange-2 text-orange-11',
    icon: 'text-orange-9',
  },
  primary: {
    badge: 'border-primary-3 bg-primary-2 text-primary-11',
    icon: 'text-primary-9',
  },
  red: { badge: 'border-red-3 bg-red-2 text-red-11', icon: 'text-red-9' },
}

const EVENT_LABELS: Record<string, MessageDescriptor> = {
  approval_cancelled: msg`Approval request cancelled`,
  approved: msg`Approved by admin`,
  dry_run_match: msg`Would apply (practice run)`,
  hidden: msg`Hidden`,
  hold_off: msg`Legal hold released`,
  hold_on: msg`Legal hold placed`,
  policies_reordered: msg`Policy order changed`,
  policy_changed: msg`Policy changed`,
  policy_created: msg`Policy created`,
  policy_deleted: msg`Policy deleted`,
  purge_failed: msg`Permanent removal failed`,
  purge_scheduled: msg`Approved for permanent removal`,
  purge_skipped: msg`Permanent removal skipped`,
  purge_started: msg`Permanent removal started`,
  purged: msg`Permanently removed`,
  queued: msg`Sent for approval`,
  rejected: msg`Rejected by admin`,
  restored: msg`Restored (now exempt)`,
  skipped_hold: msg`Skipped (legal hold)`,
  trashed: msg`Moved to the bin`,
  unhidden: msg`Unhidden (now exempt)`,
}

const formatDate = (iso: null | string | undefined) =>
  iso
    ? new Date(iso).toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : '—'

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

  const move = (index: number, delta: -1 | 1) => {
    const ids = policies.map((p) => p.id)
    const target = index + delta
    if (target < 0 || target >= ids.length) return
    ;[ids[index], ids[target]] = [ids[target], ids[index]]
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
    move,
    policies,
    reorderPending: false,
    togglingId: '',
    setEnabled,
  })
  live.current = {
    move,
    policies,
    reorderPending: reorder.isPending,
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

  const {
    page,
    pageSize,
    pagination,
    paginationModel,
    onPageChange,
    onPageSizeChange,
    onPaginationChange,
  } = useSettingsTablePagination(10)

  const columnHelper = useMemo(() => createColumnHelper<RetentionPolicy>(), [])
  const columns = useMemo(
    () => [
      columnHelper.display({
        header: t`Order`,
        id: 'order',
        size: 72,
        cell: (info) => {
          const { move, policies, reorderPending } = live.current
          const index = info.row.index
          return (
            <div
              className='flex items-center gap-0.5'
              onClick={(e) => e.stopPropagation()}
            >
              <span className='w-4 text-center text-xs font-semibold text-gray-11'>
                {index + 1}
              </span>
              <IconButton
                ariaLabel={t`Move up`}
                color='gray'
                disabled={index === 0 || reorderPending}
                icon='lucide:chevron-up'
                size='xs'
                variant='ghost'
                onClick={() => move(index, -1)}
              />
              <IconButton
                ariaLabel={t`Move down`}
                color='gray'
                disabled={index === policies.length - 1 || reorderPending}
                icon='lucide:chevron-down'
                size='xs'
                variant='ghost'
                onClick={() => move(index, 1)}
              />
            </div>
          )
        },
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
        cell: (info) => {
          const meta = actionMeta(info.getValue())
          return (
            <span
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold',
                badgeOf(meta.color).badge,
              )}
            >
              <Icon
                className={cn('size-3.5', badgeOf(meta.color).icon)}
                name={meta.icon}
              />
              {i18n._(meta.name)}
            </span>
          )
        },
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

  const table = useReactTable({
    ...settingsTableCoreOptions,
    ...paginationModel,
    columns,
    data: policies,
    state: { pagination },
    getFilteredRowModel: getFilteredRowModel(),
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
            {t`Rules run top to bottom. The first rule that matches a document wins, even when its action is No Action.`}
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

          <Pagination
            className='mt-4 shrink-0'
            itemLabel={t`Policies`}
            page={page}
            pageSize={pageSize}
            showPageNumbers={false}
            totalItems={table.getFilteredRowModel().rows.length}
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

function ApprovalsSection({ repositoryId: id }: { repositoryId: string }) {
  const { i18n, t } = useLingui()
  const approvalsQuery = useRetentionApprovals(id)
  const decide = useDecideRetentionApproval(id)
  const run = (approvalId: string, decision: 'approve' | 'reject') =>
    decide.mutate(
      { approvalId, decision },
      {
        onError: (e) => fail(e, t`The decision could not be saved.`),
        onSuccess: (r) =>
          showToast({
            message:
              r.outcome === 'cancelled'
                ? r.message || t`The request was cancelled.`
                : decision === 'approve'
                  ? t`Approved.`
                  : t`Rejected. The document is left alone from now on.`,
            variant: r.outcome === 'cancelled' ? 'info' : 'success',
          }),
      },
    )
  return (
    <AnimateFadeIn>
      <div className='flex flex-col gap-3'>
        <p className='text-xs text-gray-10'>
          {t`Documents waiting for an admin. Approve runs the action (an approved permanent delete goes to the bin and is removed on the next daily run). Reject leaves the document alone for good.`}
        </p>
        {approvalsQuery.isError && (
          <ErrorBox
            text={retentionErrorMessage(
              approvalsQuery.error,
              t`The approval list could not be loaded.`,
            )}
          />
        )}
        <ListBox
          empty={t`Nothing waiting for approval.`}
          loading={approvalsQuery.isLoading}
          rows={(approvalsQuery.data ?? []).map((a) => ({
            actions: (
              <>
                <Button
                  disabled={decide.isPending}
                  label={t`Approve`}
                  size='xs'
                  onClick={() => run(a.id, 'approve')}
                />
                <Button
                  color='gray'
                  disabled={decide.isPending}
                  label={t`Reject`}
                  size='xs'
                  variant='outline'
                  onClick={() => run(a.id, 'reject')}
                />
              </>
            ),
            key: a.id,
            left: a.itemName || t`(no name)`,
            right: `${i18n._(actionMeta(a.action).name)} · ${a.policyName ?? ''} · ${formatDate(a.requestedAtUtc)}`,
          }))}
        />
      </div>
    </AnimateFadeIn>
  )
}

function ErrorBox({ text }: { text: string }) {
  return (
    <div className='rounded-lg border border-red-4 bg-red-2 px-4 py-3 text-xs text-red-11'>
      {text}
    </div>
  )
}

function HistorySection({ repositoryId: id }: { repositoryId: string }) {
  const { i18n, t } = useLingui()
  const [historyPage, setHistoryPage] = useState(1)
  const audit = useRetentionAudit(id, historyPage)
  const total = audit.data?.total ?? 0

  /** A switch on/off is stored as policy_changed with { isEnabled }; say which instead of "Policy changed". */
  const eventLabel = (event: string, detailsJson: null | string) => {
    if (event === 'policy_changed' && detailsJson) {
      try {
        const details = JSON.parse(detailsJson) as { isEnabled?: boolean }
        if (typeof details.isEnabled === 'boolean')
          return details.isEnabled ? t`Policy turned on` : t`Policy turned off`
      } catch {
        // not a switch change; fall through to the general label
      }
    }
    return EVENT_LABELS[event] ? i18n._(EVENT_LABELS[event]) : event
  }

  return (
    <AnimateFadeIn>
      <div className='flex flex-col gap-3'>
        <p className='text-xs text-gray-10'>
          {t`Everything retention did in this folder, newest first: which document, what happened, which rule, and who.`}
        </p>
        {audit.isError && (
          <ErrorBox
            text={retentionErrorMessage(
              audit.error,
              t`The history could not be loaded.`,
            )}
          />
        )}
        <ListBox
          empty={t`Events appear here after a policy is saved or a run happens.`}
          loading={audit.isLoading}
          rows={(audit.data?.entries ?? []).map((e) => ({
            key: String(e.id),
            left: `${formatDate(e.createdAtUtc)} · ${e.itemName || e.policyName || '—'}`,
            right: `${eventLabel(e.event, e.detailsJson)}${e.policyName && e.itemName ? ` · ${e.policyName}` : ''} · ${e.actorKind === 'user' ? t`Admin` : t`Retention job`}${e.dryRun ? ` · ${t`practice`}` : ''}`,
          }))}
        />
        {total > 25 && (
          <Pagination
            itemLabel={t`Events`}
            page={historyPage}
            pageSize={25}
            showPageNumbers={false}
            totalItems={total}
            onPageChange={setHistoryPage}
            onPageSizeChange={() => {}}
          />
        )}
      </div>
    </AnimateFadeIn>
  )
}

function ListBox({
  empty,
  loading,
  rows,
}: {
  empty: string
  loading: boolean
  rows: { actions?: ReactNode; key: string; left: string; right: string }[]
}) {
  if (loading)
    return (
      <div className='rounded-md border border-dashed border-[var(--border-default)] py-6 text-center text-xs text-gray-10'>
        …
      </div>
    )
  if (rows.length === 0)
    return (
      <div className='rounded-md border border-dashed border-[var(--border-default)] py-6 text-center text-xs text-gray-10'>
        {empty}
      </div>
    )
  return (
    <div className='divide-y divide-[var(--border-default)] rounded-lg border border-[var(--border-default)] bg-surface shadow-2xs'>
      {rows.map((r) => (
        <div
          className='flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs transition hover:bg-gray-2'
          key={r.key}
        >
          <span className='min-w-0 truncate font-medium text-gray-13'>
            {r.left}
          </span>
          <div className='flex items-center gap-3'>
            <span className='text-gray-10'>{r.right}</span>
            {r.actions && (
              <div className='flex items-center gap-2'>{r.actions}</div>
            )}
          </div>
        </div>
      ))}
    </div>
  )
}

function NextRunSection({ repositoryId: id }: { repositoryId: string }) {
  const { i18n, t } = useLingui()
  const preview = useRetentionPreview(id)
  const nextRunText = (date: string, count: number) =>
    t`What the next daily run would do on ${date}: ${count} document(s). Nothing is changed by this preview.`
  const daysOld = (ageDays: number) => t`${ageDays} days old`
  return (
    <AnimateFadeIn>
      <div className='flex flex-col gap-3'>
        <div className='flex items-center justify-between'>
          <p className='text-xs text-gray-10'>
            {preview.data
              ? nextRunText(
                  formatDate(preview.data.evaluatedOn),
                  preview.data.total,
                )
              : t`What the next daily run would do. Nothing is changed by this preview.`}
          </p>
          <Button
            color='gray'
            icon='lucide:refresh-cw'
            label={t`Refresh`}
            loading={preview.isFetching}
            size='xs'
            variant='outline'
            onClick={() => void preview.refetch()}
          />
        </div>
        {(preview.data?.warnings ?? []).map((w) => (
          <div
            className='rounded-md border border-orange-3 bg-orange-2 px-3 py-2 text-xs text-orange-11'
            key={w}
          >
            {w}
          </div>
        ))}
        {preview.isError && (
          <ErrorBox
            text={retentionErrorMessage(
              preview.error,
              t`The preview could not be loaded.`,
            )}
          />
        )}
        <ListBox
          empty={t`Nothing would change on the next run.`}
          loading={preview.isLoading}
          rows={(preview.data?.rows ?? []).map((r) => ({
            key: r.itemId,
            left: r.fileName || t`(no name)`,
            right: `${r.policyName} · ${i18n._(actionMeta(r.action).name)} · ${i18n._(OUTCOME_LABELS[r.outcome])} · ${daysOld(r.ageDays)}`,
          }))}
        />
      </div>
    </AnimateFadeIn>
  )
}

function StoredSection({ repositoryId: id }: { repositoryId: string }) {
  const { t } = useLingui()
  const stored = useRetentionStoredItems(id)
  const act = useRetentionItemAction(id)
  const binText = (since: string, daysLeft: number) =>
    t`In the bin since ${since}, removed in ${daysLeft} day(s)`
  const hiddenText = (since: string) => t`Hidden since ${since}`
  return (
    <AnimateFadeIn>
      <div className='flex flex-col gap-3'>
        <p className='text-xs text-gray-10'>
          {t`Documents retention has hidden or moved to the bin. A document you bring back is left alone by retention from then on.`}
        </p>
        {stored.isError && (
          <ErrorBox
            text={retentionErrorMessage(
              stored.error,
              t`The list could not be loaded.`,
            )}
          />
        )}
        <ListBox
          empty={t`No hidden or binned documents.`}
          loading={stored.isLoading}
          rows={(stored.data ?? []).map((s) => ({
            actions: (
              <Button
                color='gray'
                disabled={act.isPending}
                icon={s.state === 'bin' ? 'tabler:restore' : 'tabler:eye'}
                label={s.state === 'bin' ? t`Restore` : t`Unhide`}
                size='xs'
                variant='outline'
                onClick={() =>
                  act.mutate(
                    {
                      action: s.state === 'bin' ? 'restore' : 'unhide',
                      itemId: s.itemId,
                    },
                    {
                      onError: (e) =>
                        fail(e, t`The document could not be brought back.`),
                      onSuccess: () =>
                        showToast({
                          message: t`Done. The document is back in the folder.`,
                          variant: 'success',
                        }),
                    },
                  )
                }
              />
            ),
            key: s.itemId,
            left: s.fileName || t`(no name)`,
            right:
              s.state === 'bin'
                ? binText(formatDate(s.since), s.daysLeft ?? 0)
                : hiddenText(formatDate(s.since)),
          }))}
        />
      </div>
    </AnimateFadeIn>
  )
}
