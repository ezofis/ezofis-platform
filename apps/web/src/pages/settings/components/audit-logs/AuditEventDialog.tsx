import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import {
  type AuditChange,
  type AuditEnvironment,
  type AuditEventRow,
  type AuditRun,
  getAuditEvent,
  getAuditRun,
} from '@/api/v6/auditLogs'
import Badge, { type BadgeColor } from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Modal from '@/components/base/Modal'
import Table from '@/components/base/table/Table'
import cn from '@/utils/cn'
import { formatDatetime } from '@/utils/dayjs'
import {
  auditPlace,
  type CustomerStep,
  customerSteps,
  eventTitle,
  eventTone,
  formatDuration,
  readable,
  show,
  targetLabel,
  tokenText,
  type Tone,
} from './auditLabels'
import AuditPlace from './AuditPlace'
import { useCategoryLabels, useSeverityLabels } from './useAuditLabels'

type Props = {
  environment?: AuditEnvironment
  /** The list as shown, for ‹ › (and the arrow keys). */
  events: AuditEventRow[]
  index: number | null
  onClose: () => void
  onIndexChange: (index: number) => void
}

/**
 * The popup of Audit & Logs, in words a customer reads: why (for an agent run), the steps or what changed on the
 * left; the result and the entry on the right; a link to the ticket. ‹ › and the arrow keys move through the list.
 */
export default function AuditEventDialog({
  environment,
  events,
  index,
  onClose,
  onIndexChange,
}: Props) {
  const { t } = useLingui()
  const navigate = useNavigate()
  const categoryLabels = useCategoryLabels()
  const severityLabels = useSeverityLabels()
  const row = index != null ? events[index] : undefined

  const detail = useQuery({
    enabled: Boolean(row),
    queryKey: ['audit-logs', 'event', row?.id, environment],
    queryFn: () => getAuditEvent(row!.id, environment),
  })
  const run = useQuery({
    enabled: Boolean(row?.runId),
    queryKey: ['audit-logs', 'run', row?.runId, environment],
    retry: false,
    queryFn: () => getAuditRun(row!.runId!, environment),
  })

  useEffect(() => {
    if (index == null) return
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target?.closest('input, textarea, select')) return
      if (e.key === 'ArrowLeft' && index > 0) onIndexChange(index - 1)
      if (e.key === 'ArrowRight' && index < events.length - 1)
        onIndexChange(index + 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [index, events.length, onIndexChange])

  if (!row) return null
  const tone = eventTone(row)
  // Before / after is for an update: something created or deleted has no "before" or no "after".
  const createdOrDeleted = /\.(created|deleted)$/.test(row.action)
  const changes = createdOrDeleted ? [] : normalizeChanges(detail.data?.changes)
  const r = run.data
  const steps = r ? customerSteps(r.stepList) : []
  const hasEvidence = steps.some((s) => s.evidence || s.errorMessage)
  const stepCount = steps.length
  const target = targetLabel(row)
  // A run on sample data (Agent Builder test set or Try it) has no ticket: say so instead of a blank.
  const correlation = detail.data?.correlationId ?? ''
  const testKind = correlation.startsWith('eval-')
    ? 'evaluation'
    : correlation.startsWith('try-')
      ? 'try'
      : r?.triggerType === 'test'
        ? 'test'
        : null
  const testLabel =
    testKind === 'evaluation'
      ? t`Test set run`
      : testKind === 'try'
        ? t`Try it run`
        : t`Test run`
  const tokenCount = r
    ? ((r.inputTokens ?? 0) + (r.outputTokens ?? 0)).toLocaleString()
    : ''
  const triggerLabels: Record<string, string> = {
    api: t`API`,
    schedule: t`Schedule`,
    user: t`A person`,
    workflow: t`Workflow step`,
  }
  const startedBy = r
    ? testKind
      ? testLabel
      : (readable(r.startedBy) ??
        triggerLabels[r.triggerType ?? ''] ??
        r.triggerType ??
        undefined)
    : undefined
  const ticket = ticketLink(row, detail.data?.context)
  const isAgent = row.actorType === 'agent' || Boolean(row.agent)
  const position = index! + 1
  const total = events.length
  const recordedAt = formatDatetime(row.createdAt, 'DD-MMM-YYYY hh:mm A')
  const doneBy = row.actorName || row.actorEmail || row.agent || t`System`
  // Created or deleted has no before / after: one sentence says what, by whom and when.
  const removed = row.action.endsWith('.deleted')
  const thing = target ?? row.targetName ?? ''
  const where = row.place ?? ''
  const nouns: Record<string, string> = {
    group: t`Group`,
    menu: t`Menu`,
    repository: t`Folder`,
    repository_field: t`Folder field`,
    role: t`Role`,
    user: t`User`,
    workflow: t`Workflow`,
  }
  const noun =
    nouns[row.targetType ?? ''] ??
    (row.targetType ?? t`Item`)
      .replace(/_/g, ' ')
      .replace(/^./, (c) => c.toUpperCase())
  const what =
    where &&
    (row.targetType === 'workflow_user' ||
      row.targetType === 'workflow_security')
      ? removed
        ? t`${thing} was removed from the workflow ${where}`
        : t`${thing} was given access to the workflow ${where}`
      : where && row.targetType === 'user_role'
        ? removed
          ? t`${thing} was removed from the role ${where}`
          : t`${thing} was given the role ${where}`
        : where && row.targetType === 'group_member'
          ? removed
            ? t`${thing} was removed from the group ${where}`
            : t`${thing} was added to the group ${where}`
          : removed
            ? t`${noun} “${thing}” was deleted`
            : t`${noun} “${thing}” was created`
  const createdOrDeletedSentence = t`${what} by ${doneBy} on ${recordedAt}.`
  const placeLabels: Record<string, string> = {
    folder: t`Folder`,
    group: t`Group`,
    menu: t`Menu`,
    role: t`Role`,
    workflow: t`Workflow`,
  }

  const openTicket = ticket
    ? () => {
        onClose()
        void navigate({
          search: {
            processId: ticket.instanceId,
            workflowId: ticket.workflowId,
          },
          to: '/requests',
        })
      }
    : undefined

  return (
    <Modal opened={index != null} width={1100} onClose={onClose}>
      <div className='flex max-h-[88vh] flex-col'>
        {/* header */}
        <div className='flex items-start gap-3 border-b border-gray-3 px-6 py-4'>
          <div className='min-w-0 flex-1'>
            <h3 className='text-17 font-semibold text-gray-13'>
              {eventTitle(row)}
            </h3>
            <div className='mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-13 text-gray-10'>
              {isAgent ? (
                <span className='rounded-full bg-primary-3 px-2 py-0.5 text-12 font-medium text-primary-11'>
                  {t`AI agent`}
                </span>
              ) : null}
              <span>
                {[row.agent || doneBy, r?.agentVersion]
                  .filter(Boolean)
                  .join(' ')}
              </span>
              <span>&middot;</span>
              <span>
                {formatDatetime(row.createdAt, 'DD-MMM-YYYY hh:mm A')}
              </span>
              {testKind ? (
                <span className='rounded-full bg-orange-3 px-2 py-0.5 text-12 font-medium text-orange-11'>
                  {testLabel}
                </span>
              ) : null}
            </div>
          </div>
          <div className='flex shrink-0 items-center gap-2'>
            <Button
              aria-label={t`Previous`}
              color='gray'
              disabled={index === 0}
              icon='lucide:chevron-left'
              variant='outline'
              onClick={() => onIndexChange(index! - 1)}
            />
            <span className='px-1 text-13 text-gray-10 tabular-nums'>
              {t`${position} of ${total}`}
            </span>
            <Button
              aria-label={t`Next`}
              color='gray'
              disabled={index === events.length - 1}
              icon='lucide:chevron-right'
              variant='outline'
              onClick={() => onIndexChange(index! + 1)}
            />
            <Button
              aria-label={t`Close`}
              color='gray'
              icon='lucide:x'
              variant='outline'
              onClick={onClose}
            />
          </div>
        </div>

        {/* body */}
        <div className='min-h-0 flex-1 overflow-y-auto bg-gray-1 px-6 py-5'>
          {detail.isLoading || (row.runId && run.isLoading) ? (
            <div className='py-10 text-center text-13 text-gray-9'>
              {t`Loading…`}
            </div>
          ) : detail.isError ? (
            <div className='py-10 text-center text-13 text-red-11'>
              {t`This entry could not be loaded.`}
            </div>
          ) : r ? (
            <div className='flex flex-col gap-4'>
              {/* the run at a glance */}
              <div className='grid grid-cols-2 gap-3 md:grid-cols-4'>
                <Stat label={t`Result`}>
                  <ResultChip result={row.result} tone={tone} />
                </Stat>
                <Stat
                  label={row.targetType === 'file' ? t`File` : t`Ticket`}
                  sub={
                    !target && testKind
                      ? t`Test on sample data, no ticket`
                      : (row.place ?? undefined)
                  }
                >
                  {target && ticket ? (
                    <button
                      className='truncate font-semibold text-primary-11 hover:underline'
                      type='button'
                      onClick={openTicket}
                    >
                      {target}
                    </button>
                  ) : (
                    <span className='truncate'>
                      {target ?? (testKind ? testLabel : '-')}
                    </span>
                  )}
                </Stat>
                <Stat
                  label={t`Time taken`}
                  sub={
                    steps.length > 0
                      ? steps.length === 1
                        ? t`1 step`
                        : t`${stepCount} steps`
                      : undefined
                  }
                >
                  {formatDuration(r.durationMs) || '-'}
                </Stat>
                <Stat
                  label={t`Credits used`}
                  sub={tokenCount ? t`${tokenCount} AI tokens` : undefined}
                >
                  {r.credits == null
                    ? '-'
                    : r.credits === 0
                      ? t`None`
                      : r.credits.toLocaleString()}
                </Stat>
              </div>

              {r.outcomeReason ? (
                <div
                  className={cn(
                    'rounded-xl border-l-4 px-4 py-3 text-14',
                    r.outcome === 'failed'
                      ? 'border-red-9 bg-red-2 text-gray-13'
                      : 'border-orange-9 bg-orange-2 text-gray-13',
                  )}
                >
                  <div className='font-semibold'>
                    {r.outcome === 'failed'
                      ? t`Why it stopped`
                      : t`Why it was sent for review`}
                  </div>
                  <div>{r.outcomeReason}</div>
                </div>
              ) : null}

              <div className='grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]'>
                <Card>
                  <div className='mb-4 flex items-baseline gap-2'>
                    <h4 className='text-15 font-semibold text-gray-13'>
                      {t`What the agent did`}
                    </h4>
                    {hasEvidence ? (
                      <span className='text-12 text-gray-9'>
                        {t`click a step to see the details`}
                      </span>
                    ) : null}
                  </div>
                  {steps.length > 0 ? (
                    <ol className='flex flex-col'>
                      {steps.map((s, i) => (
                        <StepRow
                          key={`${s.seq}-${s.name}`}
                          last={i === steps.length - 1}
                          step={s}
                        />
                      ))}
                    </ol>
                  ) : (
                    <div className='text-13 text-gray-9'>
                      {t`The steps of this run were not recorded, or are older than the live period.`}
                    </div>
                  )}
                  {changes.length > 0 ? (
                    <section className='mt-5'>
                      <h4 className='mb-3 text-15 font-semibold text-gray-13'>
                        {t`What changed`}
                      </h4>
                      <Changes changes={changes} />
                    </section>
                  ) : null}
                </Card>

                <Card title={t`Details`}>
                  <KeyValues
                    narrow
                    rows={[
                      [t`Agent`, row.agent ?? r.agent],
                      [t`Version`, r.agentVersion ?? undefined],
                      [
                        placeLabels[row.placeType ?? ''] ?? t`In`,
                        auditPlace(row) ? (
                          <AuditPlace event={row} key='p' />
                        ) : (
                          (row.place ?? undefined)
                        ),
                      ],
                      [t`Started by`, startedBy],
                      [t`Tokens`, tokenText(r) || undefined],
                      [
                        t`Severity`,
                        row.severity !== 'info' ? (
                          <Badge
                            color={SEVERITY_BADGE[row.severity] ?? 'gray'}
                            key='s'
                            label={severityLabels[row.severity] ?? row.severity}
                          />
                        ) : undefined,
                      ],
                    ]}
                  />
                </Card>
              </div>
            </div>
          ) : (
            <div className='grid gap-5 lg:grid-cols-[minmax(0,1fr)_360px]'>
              <Card>
                {changes.length > 0 ? (
                  <section>
                    <h4 className='mb-3 text-15 font-semibold text-gray-13'>
                      {t`What changed`}
                    </h4>
                    <Changes changes={changes} />
                  </section>
                ) : createdOrDeleted && !row.runId ? (
                  <p className='text-15 leading-relaxed text-gray-13'>
                    {createdOrDeletedSentence}
                  </p>
                ) : (
                  <div className='text-13 text-gray-9'>
                    {row.runId
                      ? t`The steps of this run were not recorded, or are older than the live period.`
                      : t`No more details were recorded for this entry.`}
                  </div>
                )}
              </Card>

              <div className='flex flex-col gap-5'>
                <Card title={t`Event`}>
                  <KeyValues
                    rows={[
                      [t`Done by`, isAgent ? t`AI agent: ${doneBy}` : doneBy],
                      [
                        t`Email`,
                        row.actorEmail && row.actorEmail !== doneBy
                          ? row.actorEmail
                          : undefined,
                      ],
                      [
                        t`Category`,
                        categoryLabels[row.category] ?? row.category,
                      ],
                      [
                        row.targetType === 'ticket'
                          ? t`Ticket`
                          : row.targetType === 'file'
                            ? t`File`
                            : t`On`,
                        target,
                      ],
                      [
                        placeLabels[row.placeType ?? ''] ?? t`In`,
                        auditPlace(row) ? (
                          <AuditPlace event={row} key='p' />
                        ) : (
                          (row.place ?? undefined)
                        ),
                      ],
                      [
                        t`Severity`,
                        <Badge
                          color={SEVERITY_BADGE[row.severity] ?? 'gray'}
                          key='s'
                          label={severityLabels[row.severity] ?? row.severity}
                        />,
                      ],
                    ]}
                  />
                </Card>

                {detail.data?.ipAddress ? (
                  <Card title={t`Where from`}>
                    <KeyValues
                      rows={[[t`IP address`, detail.data.ipAddress]]}
                    />
                  </Card>
                ) : null}
              </div>
            </div>
          )}
        </div>

        {/* footer */}
        <div className='flex items-center gap-3 border-t border-gray-3 px-6 py-3'>
          <span className='text-13 text-gray-9'>
            {t`Recorded ${recordedAt} · cannot be edited`}
          </span>
          <div className='ml-auto flex items-center gap-2'>
            {r ? (
              <Button
                color='gray'
                label={t`Export this run`}
                variant='outline'
                onClick={() => exportRun(row, r, target)}
              />
            ) : null}
            {openTicket ? (
              <Button label={t`Open ticket`} onClick={openTicket} />
            ) : null}
          </div>
        </div>
      </div>
    </Modal>
  )
}

/** Downloads the run as a small CSV: what happened and each step. */
function exportRun(row: AuditEventRow, run: AuditRun, target?: string) {
  const cell = (v: unknown) => `"${show(v).replace(/"/g, '""')}"`
  const lines = [
    ['Event', eventTitle(row)],
    ['Ticket', target ?? ''],
    ['Agent', [run.agent, run.agentVersion].filter(Boolean).join(' ')],
    ['Result', row.result],
    ['Reason', run.outcomeReason ?? ''],
    ['Date', formatDatetime(row.createdAt, 'DD-MMM-YYYY hh:mm A')],
    ['Time taken', formatDuration(run.durationMs)],
    ['Tokens', tokenText(run)],
    ['Credits', run.credits ?? ''],
    [],
    ['Step', 'Result', 'Details', 'Time taken'],
    ...customerSteps(run.stepList).map((s) => [
      s.name,
      s.status,
      s.summary ?? '',
      formatDuration(s.durationMs),
    ]),
  ].map((l) => l.map(cell).join(','))
  const blob = new Blob([lines.join('\r\n')], { type: 'text/csv' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `agent-run-${(target || run.agent).replace(/[^\w.-]+/g, '-')}.csv`
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** The ticket an entry is about, when it says where to open it (agents write workflow_id and instance_id). */
function ticketLink(
  row: AuditEventRow,
  context: Record<string, unknown> | null | undefined,
): { instanceId: string; workflowId: string } | undefined {
  const workflowId = context?.workflow_id
  const instanceId = context?.instance_id ?? row.targetId
  if (row.targetType !== 'ticket') return undefined
  if (typeof workflowId !== 'string' || typeof instanceId !== 'string')
    return undefined
  return { instanceId, workflowId }
}

const SEVERITY_BADGE: Record<string, BadgeColor> = {
  critical: 'red',
  error: 'red',
  info: 'blue',
  warning: 'orange',
}

export function ResultChip({ result, tone }: { result: string; tone: Tone }) {
  const { t } = useLingui()
  const label =
    result === 'failed'
      ? t`Failed`
      : result === 'denied'
        ? t`Denied`
        : result === 'review'
          ? t`Sent for review`
          : tone === 'warn'
            ? t`Warning`
            : tone === 'bad'
              ? t`Error`
              : t`Done`
  return <Badge color={TONE_BADGE[tone]} label={label} />
}

function Card({
  children,
  title,
}: {
  children: React.ReactNode
  title?: string
}) {
  return (
    <div className='rounded-xl border border-gray-3 bg-surface p-5'>
      {title ? (
        <h4 className='mb-3 text-15 font-semibold text-gray-13'>{title}</h4>
      ) : null}
      {children}
    </div>
  )
}

function Changes({ changes }: { changes: AuditChange[] }) {
  const { t } = useLingui()
  return (
    <Table>
      <thead>
        <tr className='text-left text-12 text-gray-10'>
          <th className='py-1 pr-3 font-medium'>{t`Field`}</th>
          <th className='py-1 pr-3 font-medium'>{t`Before`}</th>
          <th className='py-1 font-medium'>{t`After`}</th>
        </tr>
      </thead>
      <tbody>
        {changes.map((c, i) => (
          <tr className='border-t border-gray-3' key={i}>
            <td className='py-1.5 pr-3 font-medium text-gray-13'>
              {c.field || '-'}
            </td>
            {c.large ? (
              <td className='py-1.5 text-gray-10' colSpan={2}>
                {t`Too large to keep, changed`}
              </td>
            ) : (
              <>
                <td className='py-1.5 pr-3 text-gray-10 line-through'>
                  {show(c.old)}
                </td>
                <td className='py-1.5 text-green-11'>{show(c.new)}</td>
              </>
            )}
          </tr>
        ))}
      </tbody>
    </Table>
  )
}

function normalizeChanges(
  changes: AuditChange[] | Record<string, unknown> | null | undefined,
): AuditChange[] {
  if (!changes) return []
  if (Array.isArray(changes)) return changes
  return Object.entries(changes).map(([field, value]) =>
    value && typeof value === 'object' && ('old' in value || 'new' in value)
      ? { field, ...(value as AuditChange) }
      : { field, new: value },
  )
}

const TONE_BADGE: Record<Tone, BadgeColor> = {
  bad: 'red',
  good: 'green',
  muted: 'gray',
  review: 'purple',
  warn: 'orange',
}

function KeyValues({
  narrow,
  rows,
}: {
  narrow?: boolean
  rows: Array<[string, React.ReactNode]>
}) {
  const shown = rows.filter(([, v]) => v != null && v !== '')
  if (shown.length === 0) return <div className='text-13 text-gray-9'>-</div>
  return (
    <dl
      className={cn(
        'grid gap-x-4 gap-y-3 text-14',
        narrow ? 'grid-cols-[84px_1fr]' : 'grid-cols-[130px_1fr]',
      )}
    >
      {shown.map(([k, v]) => (
        <div className='contents' key={k}>
          <dt className='text-gray-10'>{k}</dt>
          <dd className='min-w-0 break-words text-gray-13'>{v}</dd>
        </div>
      ))}
    </dl>
  )
}

/** One figure of the run at a glance: a small label, the value, and a line under it. */
function Stat({
  children,
  label,
  sub,
}: {
  children: React.ReactNode
  label: string
  sub?: string
}) {
  return (
    <div className='flex min-w-0 flex-col gap-1 rounded-xl border border-gray-3 bg-surface px-4 py-3'>
      <span className='text-12 font-medium tracking-wide text-gray-10 uppercase'>
        {label}
      </span>
      <span className='flex min-w-0 items-center text-17 font-semibold text-gray-13 tabular-nums'>
        {children}
      </span>
      {sub ? <span className='truncate text-12 text-gray-9'>{sub}</span> : null}
    </div>
  )
}

const STEP_ICON: Record<string, { cls: string; icon: string }> = {
  done: { cls: 'bg-green-3 text-green-11', icon: 'lucide:check' },
  failed: { cls: 'bg-red-3 text-red-11', icon: 'lucide:x' },
  review: { cls: 'bg-orange-3 text-orange-11', icon: 'lucide:triangle-alert' },
  skipped: { cls: 'bg-gray-3 text-gray-10', icon: 'lucide:minus' },
}

function StepRow({ last, step }: { last: boolean; step: CustomerStep }) {
  const [open, setOpen] = useState(false)
  const status = STEP_ICON[step.status] ?? STEP_ICON.done
  // What the step did (read, checked, searched...); a failed or flagged step keeps its warning icon.
  const look = step.status === 'done' ? { ...status, icon: step.icon } : status
  const evidence = step.evidence ? Object.entries(step.evidence) : []
  const canOpen = evidence.length > 0 || Boolean(step.errorMessage)
  const flagged = step.status === 'review' || step.status === 'failed'
  return (
    <li className='relative flex gap-3 pb-3 last:pb-0'>
      {last ? null : (
        <span className='absolute top-9 bottom-0 left-[15px] w-px bg-gray-4' />
      )}
      <span
        className={cn(
          'mt-1 grid h-8 w-8 shrink-0 place-items-center rounded-full',
          look.cls,
        )}
      >
        <Icon icon={look.icon} width={15} />
      </span>
      <div
        role={canOpen ? 'button' : undefined}
        tabIndex={canOpen ? 0 : undefined}
        className={cn(
          'min-w-0 flex-1 rounded-lg border px-3 py-2',
          flagged
            ? step.status === 'failed'
              ? 'border-red-5 bg-red-1'
              : 'border-orange-5 bg-orange-1'
            : 'border-transparent',
          canOpen && 'cursor-pointer hover:bg-gray-2',
        )}
        onClick={() => canOpen && setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (canOpen && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault()
            setOpen((v) => !v)
          }
        }}
      >
        <div className='flex items-baseline gap-2'>
          <span className='text-14 font-medium text-gray-13'>{step.name}</span>
          {canOpen ? (
            <Icon
              className='shrink-0 self-center text-gray-8'
              icon={open ? 'lucide:chevron-up' : 'lucide:chevron-down'}
              width={14}
            />
          ) : null}
          <span className='ml-auto shrink-0 text-12 text-gray-9 tabular-nums'>
            {formatDuration(step.durationMs)}
          </span>
        </div>
        {step.summary ? (
          <div
            className={cn(
              'mt-0.5 text-13',
              flagged
                ? step.status === 'failed'
                  ? 'text-red-11'
                  : 'text-orange-11'
                : 'text-gray-10',
            )}
          >
            {step.summary}
          </div>
        ) : null}
        {open ? (
          <div className='mt-2 border-t border-gray-3 pt-2 text-12'>
            {step.errorMessage ? (
              <div className='mb-1 text-red-11'>{step.errorMessage}</div>
            ) : null}
            {evidence.length > 0 ? (
              <dl className='grid grid-cols-[160px_1fr] gap-x-3 gap-y-1'>
                {evidence.map(([k, v]) => (
                  <div className='contents' key={k}>
                    <dt className='text-gray-10 first-letter:uppercase'>
                      {k.replace(/_/g, ' ')}
                    </dt>
                    <dd className='break-words text-gray-13'>
                      {Array.isArray(v) &&
                      v.every((x) => typeof x === 'string') ? (
                        <ul className='list-disc pl-4'>
                          {v.map((x, i) => (
                            <li key={i}>{x}</li>
                          ))}
                        </ul>
                      ) : (
                        show(v)
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  )
}
