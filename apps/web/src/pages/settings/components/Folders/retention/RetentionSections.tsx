import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import { type ReactNode, useState } from 'react'
import {
  type RetentionAction,
  type RetentionDecisionResult,
  retentionErrorMessage,
  type RetentionRun,
} from '@/api/v6/folder/retention'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import Pagination from '@/components/base/pagination/Pagination'
import showToast from '@/components/base/toast/showToast'
import { AnimateFadeIn } from '@/components/common/animations'
import cn from '@/utils/cn'
import {
  useBulkDecideRetentionApprovals,
  useDecideRetentionApproval,
  useRetentionApprovals,
  useRetentionAudit,
  useRetentionItemAction,
  useRetentionPolicies,
  useRetentionPreview,
  useRetentionRuns,
  useRetentionStoredItems,
} from './queries'
import { actionMeta, OUTCOME_LABELS } from './retentionModel'

/** Same badge pattern as the Folder Security tables (border -3, background -2, text -11, icon -9). */
/** Same pill as the Folder Configuration list (rounded 10px, border -5, background -2, text -11). */
const ACTION_BADGE_CLASS: Record<string, { badge: string; icon: string }> = {
  gray: {
    badge: 'border-[var(--gray-4)] bg-[var(--gray-2)] text-[var(--gray-11)]',
    icon: 'text-[var(--gray-9)]',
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
}

const badgeOf = (color: string) =>
  ACTION_BADGE_CLASS[color] ?? ACTION_BADGE_CLASS.gray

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

const formatTime = (iso: string) =>
  new Date(iso).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  })

const fail = (error: unknown, fallback: string) =>
  showToast({
    message: retentionErrorMessage(error, fallback),
    variant: 'error',
  })

export function ActionBadge({
  action,
  size = 'md',
}: {
  action: RetentionAction
  size?: 'md' | 'sm'
}) {
  const { i18n } = useLingui()
  const meta = actionMeta(action)
  const colors = badgeOf(meta.color)
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-[10px] border font-normal whitespace-nowrap',
        size === 'sm' ? 'px-2 py-0.5 text-[11px]' : 'px-2.5 py-0.5 text-xs',
        colors.badge,
      )}
    >
      <Icon className={cn('size-3', colors.icon)} name={meta.icon} />
      {i18n._(meta.name)}
    </span>
  )
}

export function ApprovalsSection({
  repositoryId: id,
}: {
  repositoryId: string
}) {
  const { t } = useLingui()
  const approvalsQuery = useRetentionApprovals(id)
  const decide = useDecideRetentionApproval(id)
  const bulk = useBulkDecideRetentionApprovals(id)
  const busy = decide.isPending || bulk.isPending
  const groups = groupBy(approvalsQuery.data ?? [], (a) => a.policyId)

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

  const runAll = (ids: string[], decision: 'approve' | 'reject') =>
    bulk.mutate(
      { decision, ids },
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

  const requested = (when: string) => t`Requested ${when}`

  return (
    <AnimateFadeIn>
      <div className='flex flex-col gap-3'>
        <p className='text-xs text-gray-10'>
          {t`Documents waiting for an admin, grouped by policy. Approve runs the action (an approved permanent delete goes to the bin and is removed on the next daily run). Reject leaves the document alone for good.`}
        </p>
        {approvalsQuery.isError && (
          <ErrorBox
            text={retentionErrorMessage(
              approvalsQuery.error,
              t`The approval list could not be loaded.`,
            )}
          />
        )}
        {approvalsQuery.isLoading ? (
          <StateBox text='…' />
        ) : groups.length === 0 ? (
          <StateBox text={t`Nothing waiting for approval.`} />
        ) : (
          groups.map(([policyId, list]) => {
            const latest = list
              .map((a) => a.requestedAtUtc)
              .sort()
              .at(-1)
            return (
              <GroupCard
                badge={<ActionBadge action={list[0].action} size='sm' />}
                count={list.length}
                defaultOpen={groups.length <= 3}
                key={policyId}
                meta={requested(formatDateTime(latest))}
                title={list[0].policyName || t`(deleted policy)`}
                actions={
                  list.length > 1 && (
                    <>
                      <Button
                        disabled={busy}
                        label={t`Approve all`}
                        size='xs'
                        onClick={() =>
                          runAll(
                            list.map((a) => a.id),
                            'approve',
                          )
                        }
                      />
                      <Button
                        color='gray'
                        disabled={busy}
                        label={t`Reject all`}
                        size='xs'
                        variant='outline'
                        onClick={() =>
                          runAll(
                            list.map((a) => a.id),
                            'reject',
                          )
                        }
                      />
                    </>
                  )
                }
              >
                {list.map((a) => (
                  <FileRow
                    detail={requested(formatDateTime(a.requestedAtUtc))}
                    key={a.id}
                    name={a.itemName || t`(no name)`}
                    actions={
                      <>
                        <Button
                          disabled={busy}
                          label={t`Approve`}
                          size='xs'
                          onClick={() => run(a.id, 'approve')}
                        />
                        <Button
                          color='gray'
                          disabled={busy}
                          label={t`Reject`}
                          size='xs'
                          variant='outline'
                          onClick={() => run(a.id, 'reject')}
                        />
                      </>
                    }
                  />
                ))}
              </GroupCard>
            )
          })
        )}
      </div>
    </AnimateFadeIn>
  )
}

export function HistorySection({ repositoryId: id }: { repositoryId: string }) {
  const { t } = useLingui()
  const [view, setView] = useState<'events' | 'runs'>('runs')
  return (
    <AnimateFadeIn>
      <div className='flex flex-col gap-3'>
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <p className='text-xs text-gray-10'>
            {view === 'runs'
              ? t`Each run, newest first: when it ran, what each policy did and to which documents.`
              : t`Everything retention did in this folder, newest first, including admin decisions and policy changes.`}
          </p>
          <div className='inline-flex shrink-0 rounded-lg border border-[var(--border-default)] bg-gray-2 p-0.5'>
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
                  'rounded-md px-3 py-1 text-xs font-medium transition active:scale-[0.98]',
                  view === value
                    ? 'bg-surface text-gray-13 shadow-2xs'
                    : 'text-gray-10 hover:text-gray-12',
                )}
                onClick={() => setView(value)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {view === 'runs' ? (
          <RunsList repositoryId={id} />
        ) : (
          <EventsList repositoryId={id} />
        )}
      </div>
    </AnimateFadeIn>
  )
}

export function NextRunSection({ repositoryId: id }: { repositoryId: string }) {
  const { i18n, t } = useLingui()
  const preview = useRetentionPreview(id)
  const rows = preview.data?.rows ?? []
  const groups = groupBy(rows, (r) => r.policyId)
  const nextRunText = (date: string, count: number) =>
    t`What the next daily run would do on ${date}: ${count} document(s), grouped by policy. Nothing is changed by this preview.`
  const daysOld = (ageDays: number) => t`${ageDays} days old`
  return (
    <AnimateFadeIn>
      <div className='flex flex-col gap-3'>
        <div className='flex items-center justify-between gap-3'>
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
        {preview.isLoading ? (
          <StateBox text='…' />
        ) : groups.length === 0 ? (
          <StateBox text={t`Nothing would change on the next run.`} />
        ) : (
          groups.map(([policyId, list]) => (
            <GroupCard
              badge={<ActionBadge action={list[0].action} size='sm' />}
              count={list.length}
              defaultOpen={groups.length <= 3}
              key={policyId}
              title={list[0].policyName}
            >
              {list.map((r) => (
                <FileRow
                  detail={`${i18n._(OUTCOME_LABELS[r.outcome])} · ${daysOld(r.ageDays)}`}
                  key={r.itemId}
                  name={r.fileName || t`(no name)`}
                />
              ))}
            </GroupCard>
          ))
        )}
      </div>
    </AnimateFadeIn>
  )
}

export function StoredSection({ repositoryId: id }: { repositoryId: string }) {
  const { t } = useLingui()
  const stored = useRetentionStoredItems(id)
  const act = useRetentionItemAction(id)
  const groups = groupBy(stored.data ?? [], (s) => s.policyId ?? '')
  const binText = (since: string, daysLeft: number) =>
    t`In the bin since ${since}, removed in ${daysLeft} day(s)`
  const hiddenText = (since: string) => t`Hidden since ${since}`
  const split = (hidden: number, bin: number) =>
    t`${hidden} hidden · ${bin} in the bin`
  return (
    <AnimateFadeIn>
      <div className='flex flex-col gap-3'>
        <p className='text-xs text-gray-10'>
          {t`Documents retention has hidden or moved to the bin, grouped by the policy that did it. A document you bring back is left alone by retention from then on.`}
        </p>
        {stored.isError && (
          <ErrorBox
            text={retentionErrorMessage(
              stored.error,
              t`The list could not be loaded.`,
            )}
          />
        )}
        {stored.isLoading ? (
          <StateBox text='…' />
        ) : groups.length === 0 ? (
          <StateBox text={t`No hidden or binned documents.`} />
        ) : (
          groups.map(([policyId, list]) => (
            <GroupCard
              count={list.length}
              defaultOpen={groups.length <= 3}
              key={policyId || 'none'}
              title={list[0].policyName || t`Other`}
              meta={split(
                list.filter((s) => s.state === 'hidden').length,
                list.filter((s) => s.state === 'bin').length,
              )}
            >
              {list.map((s) => (
                <FileRow
                  key={s.itemId}
                  name={s.fileName || t`(no name)`}
                  actions={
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
                              fail(
                                e,
                                t`The document could not be brought back.`,
                              ),
                            onSuccess: () =>
                              showToast({
                                message: t`Done. The document is back in the folder.`,
                                variant: 'success',
                              }),
                          },
                        )
                      }
                    />
                  }
                  detail={
                    s.state === 'bin'
                      ? binText(formatDate(s.since), s.daysLeft ?? 0)
                      : hiddenText(formatDate(s.since))
                  }
                />
              ))}
            </GroupCard>
          ))
        )}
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

function FileRow({
  actions,
  detail,
  name,
}: {
  actions?: ReactNode
  detail: string
  name: string
}) {
  return (
    <div className='flex flex-wrap items-center justify-between gap-3 py-2 pr-3 pl-9 text-xs transition hover:bg-gray-2'>
      <span className='flex min-w-0 items-center gap-2 font-medium text-gray-13'>
        <Icon
          className='size-3.5 shrink-0 text-gray-9'
          name='tabler:file-text'
        />
        <span className='truncate'>{name}</span>
      </span>
      <div className='flex items-center gap-3'>
        <span className='text-gray-10'>{detail}</span>
        {actions && <div className='flex items-center gap-2'>{actions}</div>}
      </div>
    </div>
  )
}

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

/** A collapsible group: one policy (or one run) with its count, and the documents inside. */
function GroupCard({
  actions,
  badge,
  bodyClassName,
  children,
  count,
  defaultOpen = false,
  icon,
  meta,
  title,
}: {
  actions?: ReactNode
  badge?: ReactNode
  bodyClassName?: string
  children: ReactNode
  count: number
  defaultOpen?: boolean
  icon?: string
  meta?: ReactNode
  title: string
}) {
  const documentCount = useDocumentCount()
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className='overflow-hidden rounded-lg border border-[var(--border-default)] bg-surface shadow-2xs'>
      <div className='flex flex-wrap items-center gap-3 px-3 py-2.5 transition hover:bg-gray-2'>
        <button
          aria-expanded={open}
          className='flex min-w-0 flex-1 items-center gap-2 text-left'
          type='button'
          onClick={() => setOpen((o) => !o)}
        >
          <Icon
            name='tabler:chevron-right'
            className={cn(
              'size-4 shrink-0 text-gray-9 transition-transform',
              open && 'rotate-90',
            )}
          />
          {icon && (
            <Icon className='size-4 shrink-0 text-gray-11' name={icon} />
          )}
          <span className='truncate text-xs font-semibold text-gray-13'>
            {title}
          </span>
          {badge}
          {meta && (
            <span className='truncate text-[11px] text-gray-10'>{meta}</span>
          )}
        </button>
        <span className='shrink-0 rounded-md border border-gray-3 bg-gray-2 px-2 py-0.5 text-[11px] font-semibold text-gray-11'>
          {documentCount(count)}
        </span>
        {actions && (
          <div className='flex shrink-0 items-center gap-2'>{actions}</div>
        )}
      </div>
      {open && (
        <AnimateFadeIn>
          <div
            className={cn(
              'divide-y divide-[var(--border-default)] border-t border-[var(--border-default)]',
              bodyClassName,
            )}
          >
            {children}
          </div>
        </AnimateFadeIn>
      )}
    </div>
  )
}

function RunsList({ repositoryId: id }: { repositoryId: string }) {
  const { t } = useLingui()
  const runs = useRetentionRuns(id)
  const policies = useRetentionPolicies(id)
  const eventLabel = useEventLabel()
  const list = runs.data ?? []
  const actionOf = new Map((policies.data ?? []).map((p) => [p.id, p.action]))

  const kindLabel = (run: RetentionRun) =>
    run.kind === 'sweep'
      ? t`Daily run`
      : run.kind === 'manual'
        ? t`Run now`
        : run.kind === 'purge'
          ? t`Permanent removal`
          : t`Run`

  if (runs.isError)
    return (
      <ErrorBox
        text={retentionErrorMessage(
          runs.error,
          t`The runs could not be loaded.`,
        )}
      />
    )
  if (runs.isLoading) return <StateBox text='…' />
  if (list.length === 0)
    return (
      <StateBox
        text={t`No run has changed anything in this folder yet. Runs that matched no documents are not listed.`}
      />
    )

  return (
    <>
      {list.map((run, index) => (
        <GroupCard
          bodyClassName='flex flex-col gap-2 divide-y-0 bg-gray-1 p-3'
          count={run.total}
          defaultOpen={index === 0}
          icon={run.kind === 'purge' ? 'tabler:trash-x' : 'tabler:player-play'}
          key={run.runId}
          meta={formatDateTime(run.startedAtUtc)}
          title={kindLabel(run)}
          badge={
            run.dryRun ? (
              <span className='shrink-0 rounded-md border border-yellow-3 bg-yellow-2 px-2 py-0.5 text-[11px] font-semibold text-yellow-11'>
                {t`Practice`}
              </span>
            ) : undefined
          }
        >
          {run.policies.map((p) => {
            const action =
              (p.policyId && actionOf.get(p.policyId)) ||
              (p.items.length ? actionOfEvent(p.items[0].event) : undefined)
            return (
              <GroupCard
                count={p.count}
                defaultOpen={run.policies.length <= 2}
                key={p.policyId ?? 'purge'}
                title={p.policyName || t`Permanent removal`}
                badge={
                  action ? <ActionBadge action={action} size='sm' /> : undefined
                }
              >
                {p.items.map((item, i) => (
                  <FileRow
                    detail={`${eventLabel(item.event)} · ${formatTime(item.atUtc)}`}
                    key={`${item.itemId ?? 'none'}-${item.event}-${i}`}
                    name={item.itemName || t`(no name)`}
                  />
                ))}
              </GroupCard>
            )
          })}
        </GroupCard>
      ))}
    </>
  )
}

function StateBox({ text }: { text: string }) {
  return (
    <div className='rounded-md border border-dashed border-[var(--border-default)] py-6 text-center text-xs text-gray-10'>
      {text}
    </div>
  )
}

function useDocumentCount() {
  const { t } = useLingui()
  return (count: number) =>
    count === 1 ? t`1 document` : t`${count} documents`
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

/** The action a run event stands for, to show the policy's badge in a run. */
const actionOfEvent = (event: string): RetentionAction | undefined =>
  event === 'hidden'
    ? 'archive'
    : event === 'trashed'
      ? 'soft_delete'
      : event.startsWith('purge')
        ? 'permanent_delete'
        : undefined

function EventsList({ repositoryId: id }: { repositoryId: string }) {
  const { t } = useLingui()
  const [historyPage, setHistoryPage] = useState(1)
  const audit = useRetentionAudit(id, historyPage)
  const eventLabel = useEventLabel()
  const total = audit.data?.total ?? 0
  const entries = audit.data?.entries ?? []

  if (audit.isError)
    return (
      <ErrorBox
        text={retentionErrorMessage(
          audit.error,
          t`The history could not be loaded.`,
        )}
      />
    )
  if (audit.isLoading) return <StateBox text='…' />
  if (entries.length === 0)
    return (
      <StateBox
        text={t`Events appear here after a policy is saved or a run happens.`}
      />
    )
  return (
    <>
      <div className='divide-y divide-[var(--border-default)] rounded-lg border border-[var(--border-default)] bg-surface shadow-2xs'>
        {entries.map((e) => (
          <div
            className='flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs transition hover:bg-gray-2'
            key={e.id}
          >
            <span className='min-w-0 truncate font-medium text-gray-13'>
              {`${formatDateTime(e.createdAtUtc)} · ${e.itemName || e.policyName || '—'}`}
            </span>
            <span className='text-gray-10'>
              {`${eventLabel(e.event, e.detailsJson)}${e.policyName && e.itemName ? ` · ${e.policyName}` : ''} · ${e.actorKind === 'user' ? t`Admin` : t`Retention job`}${e.dryRun ? ` · ${t`practice`}` : ''}`}
            </span>
          </div>
        ))}
      </div>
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
    </>
  )
}
