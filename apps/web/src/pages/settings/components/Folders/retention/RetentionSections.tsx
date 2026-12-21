import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import {
  type ColumnDef,
  type ExpandedState,
  getExpandedRowModel,
  useReactTable,
} from '@tanstack/react-table'
import { type ReactNode, useMemo, useState } from 'react'
import {
  type RetentionAction,
  type RetentionDecisionResult,
  retentionErrorMessage,
  type RetentionRun,
} from '@/api/v6/folder/retention'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import ConfirmDialog from '@/components/base/ConfirmDialog'
import DataTable from '@/components/base/data-table/DataTable'
import Icon from '@/components/base/icon/Icon'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import { DEFAULT_PAGE_SIZE } from '@/components/base/pagination/constants'
import Pagination from '@/components/base/pagination/Pagination'
import showToast from '@/components/base/toast/showToast'
import { AnimateFadeIn } from '@/components/common/animations'
import { getFileIcon } from '@/pages/requests/components/request/components/sections/attachment/Attachments'
import cn from '@/utils/cn'
import {
  settingsHeaderMeta,
  settingsTableCoreOptions,
} from '../../../helpers/settingsDataTable'
import {
  useBulkDecideRetentionApprovals,
  useDecideRetentionApproval,
  useDeleteRetentionItem,
  useRetentionApprovals,
  useRetentionAudit,
  useRetentionItemAction,
  useRetentionPolicies,
  useRetentionPreview,
  useRetentionRuns,
  useRetentionStoredItems,
} from './queries'
import RetentionDocumentPreview, {
  type PreviewIntent,
} from './RetentionDocumentPreview'
import { actionMeta, OUTCOME_LABELS } from './retentionModel'

type PillColor = 'gray' | 'green' | 'orange' | 'primary' | 'red' | 'yellow'

/** Same pill as the Folder Configuration list (rounded 10px, border -5, background -2/-3, text -11). */
const PILL_CLASS: Record<PillColor, { badge: string; icon: string }> = {
  gray: {
    badge: 'border-[var(--gray-4)] bg-[var(--gray-2)] text-[var(--gray-11)]',
    icon: 'text-[var(--gray-9)]',
  },
  green: {
    badge: 'border-[var(--green-5)] bg-[var(--green-3)] text-[var(--green-11)]',
    icon: 'text-[var(--green-9)]',
  },
  orange: {
    badge:
      'border-[var(--orange-5)] bg-[var(--orange-2)] text-[var(--orange-11)]',
    icon: 'text-[var(--orange-9)]',
  },
  primary: {
    badge:
      'border-[var(--primary-5)] bg-[var(--primary-2)] text-[var(--primary-11)]',
    icon: 'text-[var(--primary-9)]',
  },
  red: {
    badge: 'border-[var(--red-5)] bg-[var(--red-2)] text-[var(--red-11)]',
    icon: 'text-[var(--red-9)]',
  },
  yellow: {
    badge:
      'border-[var(--yellow-5)] bg-[var(--yellow-2)] text-[var(--yellow-11)]',
    icon: 'text-[var(--yellow-9)]',
  },
}

export function ActionBadge({ action }: { action: RetentionAction }) {
  const { i18n } = useLingui()
  const meta = actionMeta(action)
  return (
    <Pill color={meta.color as PillColor} icon={meta.icon}>
      {i18n._(meta.name)}
    </Pill>
  )
}

function Pill({
  children,
  color,
  icon,
}: {
  children: ReactNode
  color: PillColor
  icon?: string
}) {
  const c = PILL_CLASS[color] ?? PILL_CLASS.gray
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-[10px] border px-2.5 py-0.5 text-xs font-normal whitespace-nowrap',
        c.badge,
      )}
    >
      {icon && <Icon className={cn('size-3', c.icon)} name={icon} />}
      {children}
    </span>
  )
}

const EVENT_LABELS: Record<string, MessageDescriptor> = {
  approval_cancelled: msg`Approval request cancelled`,
  approved: msg`Approved by admin`,
  dry_run_match: msg`Would apply (practice run)`,
  hidden: msg`Archived`,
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
  unhidden: msg`Restored from archive (now exempt)`,
}

/** Pill colour per event, matching the action colours (hide = primary, bin = orange, remove = red). */
const eventColor = (event: string): PillColor =>
  event === 'hidden'
    ? 'primary'
    : event === 'trashed'
      ? 'orange'
      : event === 'queued'
        ? 'yellow'
        : event.startsWith('purge') || event === 'purged'
          ? 'red'
          : event === 'approved' || event === 'restored' || event === 'unhidden'
            ? 'green'
            : 'gray'

const formatDate = (iso: null | string | undefined) =>
  iso
    ? new Date(iso).toLocaleDateString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    : '—'

const formatDateTime = (iso: null | string | undefined) =>
  iso
    ? new Date(iso).toLocaleString(undefined, {
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        month: 'short',
        year: 'numeric',
      })
    : '—'

const fail = (error: unknown, fallback: string) =>
  showToast({
    message: retentionErrorMessage(error, fallback),
    variant: 'error',
  })

/** Groups in first-seen order. */
function groupBy<T>(list: T[], key: (item: T) => string) {
  const map = new Map<string, T[]>()
  for (const item of list) {
    const k = key(item)
    const bucket = map.get(k)
    if (bucket) bucket.push(item)
    else map.set(k, [item])
  }
  return [...map.entries()]
}

function useEventLabel() {
  const { i18n, t } = useLingui()
  /** A switch on/off is stored as policy_changed with { isEnabled }; say which instead of "Policy changed". */
  return (event: string, detailsJson?: null | string) => {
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
}

const textCell = (value: ReactNode) => (
  <span className='text-sm text-[var(--gray-12)]'>{value}</span>
)

/** Same file-type icon (PDF, Word, Excel, image, …) and size as the Folders file list. */
const fileCell = (name: string) => (
  <span className='inline-flex min-w-0 items-center gap-2.5 text-sm font-semibold text-[var(--gray-13)]'>
    <Icon className='size-5 shrink-0' name={getFileIcon(name)} />
    <span className='truncate'>{name}</span>
  </span>
)

/** The document name as a link that opens the preview, styled like the Folders file list. */
const fileLink = (name: string, onOpen: () => void) => (
  <button
    className='inline-flex max-w-full min-w-0 items-center gap-2.5 text-left text-sm font-semibold text-[var(--primary-9)] hover:underline active:opacity-80'
    type='button'
    onClick={(e) => {
      e.stopPropagation()
      onOpen()
    }}
  >
    <Icon className='size-5 shrink-0' name={getFileIcon(name)} />
    <span className='truncate'>{name}</span>
  </button>
)

type Group<T> = { id: string; items: T[]; label: string }

/**
 * Table rows here mix DataTable group headers and document rows, so cells read fields loosely (DataTable's own
 * row type is loose the same way).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LooseRow = any

export function ApprovalsSection({
  repositoryId: id,
}: {
  repositoryId: string
}) {
  const { t } = useLingui()
  const meta = useColumnMeta()
  const preview = useDocumentPreview(id)
  const approvalsQuery = useRetentionApprovals(id)
  const decide = useDecideRetentionApproval(id)
  const bulk = useBulkDecideRetentionApprovals(id)
  const busy = decide.isPending || bulk.isPending
  const approvals = useMemo(
    () => approvalsQuery.data ?? [],
    [approvalsQuery.data],
  )
  const groups = useMemo(
    () =>
      groupBy(approvals, (a) => a.policyId).map(([policyId, list]) => ({
        id: policyId,
        items: list,
        label: list[0].policyName || t`(deleted policy)`,
      })),
    [approvals, t],
  )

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

  const runAll = (decision: 'approve' | 'reject') =>
    bulk.mutate(
      { decision, ids: approvals.map((a) => a.id) },
      {
        onError: (e) => fail(e, t`The decisions could not be saved.`),
        onSuccess: (results: RetentionDecisionResult[]) => {
          const skipped = results.filter(
            (r) => r.outcome === 'cancelled' || r.outcome === 'not_found',
          ).length
          showToast({
            message: skipped
              ? t`Done. ${skipped} request(s) were skipped (legal hold or changed); see History.`
              : decision === 'approve'
                ? t`All approved.`
                : t`All rejected. Those documents are left alone from now on.`,
            variant: skipped ? 'info' : 'success',
          })
        },
      },
    )

  // Cells read the busy flag from here so the columns stay stable.
  const live = { busy, run }
  const columns = useMemo<ColumnDef<LooseRow, LooseRow>[]>(
    () => [
      {
        accessorKey: 'itemName',
        header: t`Document`,
        id: 'document',
        meta: meta(t`Document`),
        size: 280,
        cell: (info) =>
          fileLink(info.getValue() || t`(no name)`, () =>
            preview.open(info.row.original.itemId),
          ),
      },
      {
        accessorKey: 'action',
        header: t`Action`,
        id: 'action',
        meta: meta(t`Action`, { disableEllipsis: true }),
        size: 160,
        cell: (info) => <ActionBadge action={info.getValue()} />,
      },
      {
        accessorKey: 'requestedAtUtc',
        header: t`Requested`,
        id: 'requested',
        meta: meta(t`Requested`),
        size: 200,
        cell: (info) => textCell(formatDateTime(info.getValue())),
      },
      {
        header: '',
        id: 'actions',
        maxSize: 56,
        minSize: 56,
        size: 56,
        cell: (info) => (
          <RowMenu
            disabled={live.busy}
            items={[
              {
                icon: 'lucide:check',
                label: t`Approve`,
                onClick: () => live.run(info.row.original.id, 'approve'),
              },
              {
                icon: 'lucide:x',
                label: t`Reject`,
                onClick: () => live.run(info.row.original.id, 'reject'),
              },
            ]}
          />
        ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, busy],
  )

  return (
    <SectionShell
      intro={t`Documents waiting for an admin, grouped by policy. Approve runs the action (an approved permanent delete goes to the bin and is removed on the next daily run). Reject leaves the document alone for good.`}
      toolbar={
        approvals.length > 1 && (
          <>
            <Button
              disabled={busy}
              label={t`Approve all`}
              size='xs'
              onClick={() => runAll('approve')}
            />
            <Button
              color='gray'
              disabled={busy}
              label={t`Reject all`}
              size='xs'
              variant='outline'
              onClick={() => runAll('reject')}
            />
          </>
        )
      }
    >
      {approvalsQuery.isError && (
        <ErrorBox
          text={retentionErrorMessage(
            approvalsQuery.error,
            t`The approval list could not be loaded.`,
          )}
        />
      )}
      {preview.element}
      <GroupedTable
        columns={columns}
        emptyDescription={t`Documents a policy sends for approval appear here.`}
        emptyIcon='tabler:user-check'
        emptyTitle={t`Nothing waiting for approval`}
        groups={groups}
        isFetching={approvalsQuery.isFetching}
        isLoading={approvalsQuery.isLoading}
        onReload={() => void approvalsQuery.refetch()}
      />
    </SectionShell>
  )
}

export function HistorySection({ repositoryId: id }: { repositoryId: string }) {
  const { t } = useLingui()
  const [view, setView] = useState<'events' | 'runs'>('runs')
  return (
    <SectionShell
      intro={
        view === 'runs'
          ? t`Each run, newest first: when it ran, what each policy did and to which documents.`
          : t`Everything retention did in this folder, newest first, including admin decisions and policy changes.`
      }
      toolbar={
        <div className='inline-flex rounded-[10px] border border-[var(--gray-4)] bg-[var(--gray-2)] p-0.5'>
          {(
            [
              ['runs', t`Runs`],
              ['events', t`All events`],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type='button'
              className={cn(
                'rounded-lg px-3 py-1 text-xs font-medium transition active:scale-[0.98]',
                view === value
                  ? 'bg-surface text-[var(--gray-13)] shadow-2xs'
                  : 'text-[var(--gray-10)] hover:text-[var(--gray-12)]',
              )}
              onClick={() => setView(value)}
            >
              {label}
            </button>
          ))}
        </div>
      }
    >
      {view === 'runs' ? (
        <RunsTable repositoryId={id} />
      ) : (
        <EventsTable repositoryId={id} />
      )}
    </SectionShell>
  )
}

export function NextRunSection({ repositoryId: id }: { repositoryId: string }) {
  const { i18n, t } = useLingui()
  const meta = useColumnMeta()
  const doc = useDocumentPreview(id)
  const preview = useRetentionPreview(id)
  const rows = useMemo(() => preview.data?.rows ?? [], [preview.data])
  const groups = useMemo(
    () =>
      groupBy(rows, (r) => r.policyId).map(([policyId, list]) => ({
        id: policyId,
        items: list.map((r) => ({ ...r, id: r.itemId })),
        label: list[0].policyName,
      })),
    [rows],
  )
  const outcomeColor = (outcome: string): PillColor =>
    outcome === 'would_apply'
      ? 'primary'
      : outcome === 'needs_approval'
        ? 'yellow'
        : 'gray'
  const daysOld = (ageDays: number) => t`${ageDays} days`

  const columns = useMemo<ColumnDef<LooseRow, LooseRow>[]>(
    () => [
      {
        accessorKey: 'fileName',
        header: t`Document`,
        id: 'document',
        meta: meta(t`Document`),
        size: 260,
        cell: (info) =>
          fileLink(info.getValue() || t`(no name)`, () =>
            doc.open(info.row.original.itemId),
          ),
      },
      {
        accessorKey: 'action',
        header: t`Action`,
        id: 'action',
        meta: meta(t`Action`, { disableEllipsis: true }),
        size: 150,
        cell: (info) => <ActionBadge action={info.getValue()} />,
      },
      {
        accessorKey: 'outcome',
        header: t`Result`,
        id: 'result',
        meta: meta(t`Result`, { disableEllipsis: true }),
        size: 190,
        cell: (info) => (
          <Pill color={outcomeColor(info.getValue())}>
            {i18n._(
              OUTCOME_LABELS[info.getValue() as keyof typeof OUTCOME_LABELS],
            )}
          </Pill>
        ),
      },
      {
        accessorKey: 'triggerDate',
        header: t`Trigger date`,
        id: 'triggerDate',
        meta: meta(t`Trigger date`),
        size: 150,
        cell: (info) => textCell(formatDate(info.getValue())),
      },
      {
        accessorKey: 'ageDays',
        header: t`Age`,
        id: 'age',
        meta: meta(t`Age`),
        size: 120,
        cell: (info) => textCell(daysOld(info.getValue())),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t],
  )

  const nextRunText = (date: string, count: number) =>
    t`What the next daily run would do on ${date}: ${count} document(s), grouped by policy. Nothing is changed by this preview.`
  return (
    <SectionShell
      intro={
        preview.data
          ? nextRunText(
              formatDate(preview.data.evaluatedOn),
              preview.data.total,
            )
          : t`What the next daily run would do. Nothing is changed by this preview.`
      }
    >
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
      {doc.element}
      <GroupedTable
        columns={columns}
        emptyDescription={t`No document meets a policy yet.`}
        emptyIcon='tabler:player-play'
        emptyTitle={t`Nothing would change on the next run`}
        groups={groups}
        isFetching={preview.isFetching}
        isLoading={preview.isLoading}
        onReload={() => void preview.refetch()}
      />
    </SectionShell>
  )
}

export function StoredSection({ repositoryId: id }: { repositoryId: string }) {
  const { t } = useLingui()
  const meta = useColumnMeta()
  const stored = useRetentionStoredItems(id)
  const act = useRetentionItemAction(id)
  const remove = useDeleteRetentionItem(id)
  const groups = useMemo(
    () =>
      groupBy(stored.data ?? [], (s) => s.policyId ?? '').map(
        ([policyId, list]) => ({
          id: policyId || 'other',
          items: list.map((s) => ({ ...s, id: s.itemId })),
          label: list[0].policyName || t`Other`,
        }),
      ),
    [stored.data, t],
  )
  const daysLeftText = (days: number) =>
    days === 1 ? t`1 day` : t`${days} days`
  const deletePrompt = (name: string) =>
    t`"${name}" and its file will be removed for good. This cannot be undone, and the document cannot be restored afterwards.`

  // Every action opens the document first, so the admin sees which file it is (names can repeat).
  const [preview, setPreview] = useState<null | {
    intent: PreviewIntent
    itemId: string
    name: string
  }>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const close = () => {
    setPreview(null)
    setConfirmDelete(false)
  }

  const bringBack = (itemId: string, intent: 'restore' | 'unarchive') =>
    act.mutate(
      { action: intent === 'restore' ? 'restore' : 'unhide', itemId },
      {
        onError: (e) => fail(e, t`The document could not be brought back.`),
        onSuccess: () => {
          close()
          showToast({
            message: t`Done. The document is back in the folder.`,
            variant: 'success',
          })
        },
      },
    )
  const deleteNow = () => {
    if (!preview) return
    remove.mutate(preview.itemId, {
      onError: (e) => fail(e, t`The document could not be deleted.`),
      onSuccess: () => {
        close()
        showToast({
          message: t`The document was deleted permanently.`,
          variant: 'success',
        })
      },
    })
  }
  const open = (itemId: string, name: string, intent: PreviewIntent) =>
    setPreview({ intent, itemId, name })
  const live = { busy: act.isPending || remove.isPending, open }

  const columns = useMemo<ColumnDef<LooseRow, LooseRow>[]>(
    () => [
      {
        accessorKey: 'fileName',
        header: t`Document`,
        id: 'document',
        meta: meta(t`Document`),
        size: 240,
        cell: (info) => {
          const s = info.row.original
          return fileLink(info.getValue() || t`(no name)`, () =>
            live.open(s.itemId, s.fileName || '', 'view'),
          )
        },
      },
      {
        accessorKey: 'summary',
        header: t`Details`,
        id: 'details',
        meta: meta(t`Details`),
        size: 240,
        cell: (info) => textCell(info.getValue() || '—'),
      },
      {
        accessorKey: 'state',
        header: t`State`,
        id: 'state',
        meta: meta(t`State`, { disableEllipsis: true }),
        size: 130,
        cell: (info) =>
          info.getValue() === 'bin' ? (
            <Pill color='orange' icon='tabler:trash'>
              {t`In the bin`}
            </Pill>
          ) : (
            <Pill color='primary' icon='tabler:archive'>
              {t`Archived`}
            </Pill>
          ),
      },
      {
        accessorKey: 'uploadedAtUtc',
        header: t`Uploaded`,
        id: 'uploaded',
        meta: meta(t`Uploaded`),
        size: 130,
        cell: (info) => textCell(formatDate(info.getValue())),
      },
      {
        accessorKey: 'since',
        header: t`Since`,
        id: 'since',
        meta: meta(t`Since`),
        size: 130,
        cell: (info) => textCell(formatDate(info.getValue())),
      },
      {
        accessorKey: 'daysLeft',
        header: t`Removed in`,
        id: 'removedIn',
        meta: meta(t`Removed in`),
        size: 120,
        cell: (info) =>
          info.row.original.state === 'bin'
            ? textCell(daysLeftText(info.getValue() ?? 0))
            : textCell('—'),
      },
      {
        header: '',
        id: 'actions',
        maxSize: 56,
        minSize: 56,
        size: 56,
        cell: (info) => {
          const s = info.row.original
          const name = s.fileName || ''
          return (
            <RowMenu
              disabled={live.busy}
              items={[
                {
                  icon: 'lucide:eye',
                  label: t`Preview`,
                  onClick: () => live.open(s.itemId, name, 'view'),
                },
                s.state === 'bin'
                  ? {
                      icon: 'lucide:rotate-ccw',
                      label: t`Restore`,
                      onClick: () => live.open(s.itemId, name, 'restore'),
                    }
                  : {
                      icon: 'lucide:archive-restore',
                      label: t`Unarchive`,
                      onClick: () => live.open(s.itemId, name, 'unarchive'),
                    },
                {
                  danger: true,
                  icon: 'lucide:trash-2',
                  label: t`Delete permanently`,
                  onClick: () => live.open(s.itemId, name, 'delete'),
                },
              ]}
            />
          )
        },
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, act.isPending, remove.isPending],
  )

  return (
    <SectionShell
      intro={t`Documents retention has archived or moved to the bin, grouped by the policy that did it. Click a document to see its file and details before you bring it back or delete it.`}
    >
      {stored.isError && (
        <ErrorBox
          text={retentionErrorMessage(
            stored.error,
            t`The list could not be loaded.`,
          )}
        />
      )}
      <GroupedTable
        columns={columns}
        emptyDescription={t`Documents a policy archives or bins appear here.`}
        emptyIcon='tabler:archive'
        emptyTitle={t`No archived or binned documents`}
        groups={groups}
        isFetching={stored.isFetching}
        isLoading={stored.isLoading}
        onReload={() => void stored.refetch()}
      />
      <RetentionDocumentPreview
        busy={live.busy}
        intent={preview?.intent ?? 'view'}
        itemId={preview?.itemId ?? null}
        repositoryId={id}
        onClose={close}
        onConfirm={(intent) =>
          intent === 'delete'
            ? setConfirmDelete(true)
            : preview && bringBack(preview.itemId, intent)
        }
      />
      <ConfirmDialog
        cancelLabel={t`Cancel`}
        confirmLabel={t`Delete permanently`}
        description={deletePrompt(preview?.name || t`(no name)`)}
        isConfirming={remove.isPending}
        opened={confirmDelete}
        title={t`Delete permanently?`}
        variant='danger'
        onCancel={() => setConfirmDelete(false)}
        onConfirm={deleteNow}
      />
    </SectionShell>
  )
}

function ErrorBox({ text }: { text: string }) {
  return (
    <div className='rounded-lg border border-red-4 bg-red-2 px-4 py-3 text-xs text-red-11'>
      {text}
    </div>
  )
}

function EventsTable({ repositoryId: id }: { repositoryId: string }) {
  const { t } = useLingui()
  const meta = useColumnMeta()
  const preview = useDocumentPreview(id)
  const [historyPage, setHistoryPage] = useState(1)
  const audit = useRetentionAudit(id, historyPage)
  const eventLabel = useEventLabel()
  const total = audit.data?.total ?? 0
  const entries = useMemo(
    () => (audit.data?.entries ?? []).map((e) => ({ ...e, id: String(e.id) })),
    [audit.data],
  )

  const columns = useMemo<ColumnDef<LooseRow, LooseRow>[]>(
    () => [
      {
        accessorKey: 'createdAtUtc',
        header: t`Time`,
        id: 'time',
        meta: meta(t`Time`),
        size: 180,
        cell: (info) => textCell(formatDateTime(info.getValue())),
      },
      {
        header: t`Document`,
        id: 'document',
        meta: meta(t`Document`),
        size: 200,
        accessorFn: (e) => e.itemName || '—',
        cell: (info) =>
          info.row.original.itemName
            ? fileLink(info.getValue(), () =>
                preview.open(info.row.original.itemId),
              )
            : textCell('—'),
      },
      {
        accessorKey: 'event',
        header: t`What happened`,
        id: 'event',
        meta: meta(t`What happened`, { disableEllipsis: true }),
        size: 220,
        cell: (info) => (
          <Pill color={eventColor(info.getValue())}>
            {eventLabel(info.getValue(), info.row.original.detailsJson)}
          </Pill>
        ),
      },
      {
        header: t`Policy`,
        id: 'policy',
        meta: meta(t`Policy`),
        size: 200,
        accessorFn: (e) => e.policyName || '—',
        cell: (info) => textCell(info.getValue()),
      },
      {
        header: t`By`,
        id: 'by',
        meta: meta(t`By`),
        size: 160,
        accessorFn: (e) =>
          `${e.actorKind === 'user' ? t`Admin` : t`Retention job`}${e.dryRun ? ` · ${t`practice`}` : ''}`,
        cell: (info) => textCell(info.getValue()),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t],
  )

  const table = useReactTable<LooseRow>({
    ...settingsTableCoreOptions,
    columns,
    data: entries,
    getRowId: (row) => row.id,
  })

  return (
    <>
      {audit.isError && (
        <ErrorBox
          text={retentionErrorMessage(
            audit.error,
            t`The history could not be loaded.`,
          )}
        />
      )}
      {preview.element}
      <div className='min-h-0 flex-1 overflow-hidden'>
        <DataTable
          emptyDescription={t`Events appear here after a policy is saved or a run happens.`}
          emptyIcon='tabler:history'
          emptyTitle={t`No events yet`}
          isLoading={audit.isLoading}
          isReLoading={audit.isFetching && !audit.isLoading}
          table={table}
          hideActionBar
          hideGrouping
          stickyHeader
          onReload={() => void audit.refetch()}
        />
      </div>
      <Pagination
        className='shrink-0'
        itemLabel={t`Events`}
        page={historyPage}
        pageSize={DEFAULT_PAGE_SIZE}
        showPageNumbers={false}
        totalItems={total}
        onPageChange={setHistoryPage}
        onPageSizeChange={() => {}}
      />
    </>
  )
}

/**
 * The standard settings table (same header, borders, colours and group rows as the other tables), with one
 * group row per policy or run. Groups start open.
 */
function GroupedTable<T extends { id: string }>({
  columns,
  emptyDescription,
  emptyIcon,
  emptyTitle,
  groups,
  isFetching,
  isLoading,
  onReload,
}: {
  columns: ColumnDef<LooseRow, LooseRow>[]
  emptyDescription: string
  emptyIcon: string
  emptyTitle: string
  groups: Group<T>[]
  isFetching: boolean
  isLoading: boolean
  onReload: () => void
}) {
  const [expanded, setExpanded] = useState<ExpandedState>(true)
  const data = useMemo(
    () =>
      groups.map((g) => ({
        group: `${g.label} (${g.items.length})`,
        id: `group:${g.id}`,
        rowType: 'group' as const,
        subRows: g.items.map((item) => ({
          ...item,
          rowType: 'item' as const,
          subRows: [],
        })),
        type: 'group' as const,
      })),
    [groups],
  )
  const table = useReactTable<LooseRow>({
    ...settingsTableCoreOptions,
    columns,
    data,
    state: { expanded },
    getExpandedRowModel: getExpandedRowModel(),
    getRowId: (row) => row.id,
    getSubRows: (row) => row.subRows,
    onExpandedChange: setExpanded,
  })
  return (
    <div className='min-h-0 flex-1 overflow-hidden'>
      <DataTable
        emptyDescription={emptyDescription}
        emptyIcon={emptyIcon}
        emptyTitle={emptyTitle}
        isLoading={isLoading}
        isReLoading={isFetching && !isLoading}
        table={table}
        hideActionBar
        hideGrouping
        stickyHeader
        onReload={onReload}
      />
    </div>
  )
}

/** The row "⋯" menu, same as the Policies and Folder Configuration tables. */
function RowMenu({
  disabled,
  items,
}: {
  disabled?: boolean
  items: {
    danger?: boolean
    icon: string
    label: string
    onClick: () => void
  }[]
}) {
  return (
    <div
      className='flex items-center justify-end'
      onClick={(e) => e.stopPropagation()}
    >
      <Menu
        position='bottom-end'
        width={200}
        withinPortal
        target={
          <IconButton
            color='gray'
            disabled={disabled}
            icon='lucide:more-horizontal'
            size='md'
            variant='ghost'
          />
        }
      >
        {items.map((item) => (
          <MenuItem
            className={item.danger ? 'text-red-11' : undefined}
            icon={item.icon}
            iconClass={item.danger ? 'text-red-11' : undefined}
            key={item.label}
            label={item.label}
            onClick={item.onClick}
          />
        ))}
      </Menu>
    </div>
  )
}

function RunsTable({ repositoryId: id }: { repositoryId: string }) {
  const { t } = useLingui()
  const meta = useColumnMeta()
  const preview = useDocumentPreview(id)
  const runs = useRetentionRuns(id)
  const policies = useRetentionPolicies(id)
  const eventLabel = useEventLabel()
  const actionOf = useMemo(
    () => new Map((policies.data ?? []).map((p) => [p.id, p.action])),
    [policies.data],
  )

  const kindLabel = (run: RetentionRun) =>
    run.kind === 'sweep'
      ? t`Daily run`
      : run.kind === 'manual'
        ? t`Run now`
        : run.kind === 'purge'
          ? t`Permanent removal`
          : t`Run`

  // One group per run; each row is a document with the policy that touched it.
  const groups = useMemo(
    () =>
      (runs.data ?? []).map((run) => ({
        id: run.runId,
        items: run.policies.flatMap((p) =>
          p.items.map((item, i) => ({
            ...item,
            action: p.policyId ? actionOf.get(p.policyId) : undefined,
            id: `${run.runId}:${p.policyId ?? 'purge'}:${item.itemId ?? 'none'}:${i}`,
            policyName: p.policyName || t`Permanent removal`,
          })),
        ),
        label: `${kindLabel(run)} · ${formatDateTime(run.startedAtUtc)}${run.dryRun ? ` · ${t`practice`}` : ''}`,
      })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runs.data, actionOf, t],
  )

  const columns = useMemo<ColumnDef<LooseRow, LooseRow>[]>(
    () => [
      {
        accessorKey: 'itemName',
        header: t`Document`,
        id: 'document',
        meta: meta(t`Document`),
        size: 240,
        cell: (info) =>
          info.row.original.itemId
            ? fileLink(info.getValue() || t`(no name)`, () =>
                preview.open(info.row.original.itemId),
              )
            : fileCell(info.getValue() || t`(no name)`),
      },
      {
        accessorKey: 'policyName',
        header: t`Policy`,
        id: 'policy',
        meta: meta(t`Policy`),
        size: 220,
        cell: (info) => (
          <span className='inline-flex min-w-0 items-center gap-2'>
            <span className='truncate text-sm text-[var(--gray-12)]'>
              {info.getValue()}
            </span>
          </span>
        ),
      },
      {
        accessorKey: 'action',
        header: t`Action`,
        id: 'action',
        meta: meta(t`Action`, { disableEllipsis: true }),
        size: 150,
        cell: (info) =>
          info.getValue() ? <ActionBadge action={info.getValue()} /> : null,
      },
      {
        accessorKey: 'event',
        header: t`What happened`,
        id: 'event',
        meta: meta(t`What happened`, { disableEllipsis: true }),
        size: 200,
        cell: (info) => (
          <Pill color={eventColor(info.getValue())}>
            {eventLabel(info.getValue())}
          </Pill>
        ),
      },
      {
        accessorKey: 'atUtc',
        header: t`Time`,
        id: 'time',
        meta: meta(t`Time`),
        size: 180,
        cell: (info) => textCell(formatDateTime(info.getValue())),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t],
  )

  return (
    <>
      {runs.isError && (
        <ErrorBox
          text={retentionErrorMessage(
            runs.error,
            t`The runs could not be loaded.`,
          )}
        />
      )}
      {preview.element}
      <GroupedTable
        columns={columns}
        emptyDescription={t`Runs that matched no documents are not listed.`}
        emptyIcon='tabler:history'
        emptyTitle={t`No run has changed anything yet`}
        groups={groups}
        isFetching={runs.isFetching}
        isLoading={runs.isLoading}
        onReload={() => void runs.refetch()}
      />
    </>
  )
}

function SectionShell({
  children,
  intro,
  toolbar,
}: {
  children: ReactNode
  intro: ReactNode
  toolbar?: ReactNode
}) {
  return (
    <AnimateFadeIn className='flex min-h-0 flex-1 flex-col'>
      <div className='flex min-h-0 flex-1 flex-col gap-3'>
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <p className='text-xs text-[var(--gray-11)]'>{intro}</p>
          {toolbar && (
            <div className='flex shrink-0 items-center gap-2'>{toolbar}</div>
          )}
        </div>
        {children}
      </div>
    </AnimateFadeIn>
  )
}

function useColumnMeta() {
  return (label: string, extra: Record<string, unknown> = {}) => ({
    ...settingsHeaderMeta.start,
    label,
    ...extra,
  })
}

/** View-only document preview, opened from a document name. */
function useDocumentPreview(repositoryId: string) {
  const [itemId, setItemId] = useState<null | string>(null)
  const element = (
    <RetentionDocumentPreview
      intent='view'
      itemId={itemId}
      repositoryId={repositoryId}
      onClose={() => setItemId(null)}
      onConfirm={() => setItemId(null)}
    />
  )
  return { element, open: setItemId }
}
