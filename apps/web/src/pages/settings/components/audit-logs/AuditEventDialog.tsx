import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import {
  type AuditChange,
  type AuditEnvironment,
  type AuditEventRow,
  type AuditRunStep,
  getAuditEvent,
  getAuditRun,
} from '@/api/v6/auditLogs'
import Badge, { type BadgeColor } from '@/components/base/Badge'
import Button from '@/components/base/button/Button'
import Modal from '@/components/base/Modal'
import Table from '@/components/base/table/Table'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import cn from '@/utils/cn'
import { formatDatetime } from '@/utils/dayjs'
import { eventTone, formatDuration, show, type Tone } from './auditLabels'

type Props = {
  environment?: AuditEnvironment
  /** The list as shown, for ‹ › (and the arrow keys). */
  events: AuditEventRow[]
  index: number | null
  onClose: () => void
  onIndexChange: (index: number) => void
}

/**
 * The popup of Settings › Audit & Logs: what happened, what changed, and for an agent the run with its steps
 * ("What happened"), plus technical details. ‹ › and the arrow keys move through the list; Esc closes.
 */
export default function AuditEventDialog({
  environment,
  events,
  index,
  onClose,
  onIndexChange,
}: Props) {
  const { t } = useLingui()
  const row = index != null ? events[index] : undefined
  const [tab, setTab] = useState<'what' | 'technical'>('what')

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

  useEffect(() => setTab('what'), [row?.id])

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
  const changes = normalizeChanges(detail.data?.changes)
  const context = detail.data?.context
  const r = run.data
  const credits = r?.credits ?? 0
  const tokensIn = r?.inputTokens ?? 0
  const tokensOut = r?.outputTokens ?? 0

  return (
    <Modal opened={index != null} width={720} onClose={onClose}>
      <div className='flex max-h-[85vh] flex-col'>
        {/* header */}
        <div className='flex items-start gap-3 border-b border-gray-3 px-5 py-4'>
          <div className='min-w-0 flex-1'>
            <h3 className='text-15 font-semibold text-gray-13'>{row.title}</h3>
            <div className='mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-12 text-gray-10'>
              <ResultChip result={row.result} tone={tone} />
              {row.agent ? (
                <span className='rounded-full bg-primary-3 px-2 py-0.5 text-primary-11'>
                  {t`AI agent`}
                </span>
              ) : null}
              <span>{row.actorName || row.actorEmail || t`System`}</span>
              <span>&middot;</span>
              <span>
                {formatDatetime(row.createdAt, 'DD-MMM-YYYY hh:mm:ss A')}
              </span>
              {r?.durationMs != null ? (
                <>
                  <span>&middot;</span>
                  <span>{formatDuration(r.durationMs)}</span>
                </>
              ) : null}
              {r?.credits != null ? (
                <>
                  <span>&middot;</span>
                  <span>
                    {r.credits === 0
                      ? t`No credit charged`
                      : t`${credits} credit(s)`}
                  </span>
                </>
              ) : null}
            </div>
          </div>
          <div className='flex shrink-0 items-center gap-1'>
            <Button
              aria-label={t`Previous`}
              color='gray'
              disabled={index === 0}
              icon='lucide:chevron-left'
              size='sm'
              variant='outline'
              onClick={() => onIndexChange(index! - 1)}
            />
            <Button
              aria-label={t`Next`}
              color='gray'
              disabled={index === events.length - 1}
              icon='lucide:chevron-right'
              size='sm'
              variant='outline'
              onClick={() => onIndexChange(index! + 1)}
            />
            <Button
              aria-label={t`Close`}
              color='gray'
              icon='lucide:x'
              size='sm'
              variant='ghost'
              onClick={onClose}
            />
          </div>
        </div>

        {/* tabs */}
        <div className='px-5 pt-2'>
          <Tabs
            value={tab}
            onChange={(v) => v && setTab(v as 'what' | 'technical')}
          >
            <Tab label={t`What happened`} value='what' />
            <Tab label={t`Technical`} value='technical' />
          </Tabs>
        </div>

        <div className='min-h-0 flex-1 overflow-y-auto px-5 py-4'>
          {detail.isLoading ? (
            <div className='py-10 text-center text-13 text-gray-9'>
              {t`Loading…`}
            </div>
          ) : detail.isError ? (
            <div className='py-10 text-center text-13 text-red-11'>
              {t`This entry could not be loaded.`}
            </div>
          ) : tab === 'what' ? (
            <div className='flex flex-col gap-5'>
              {r?.outcomeReason ? (
                <div
                  className={cn(
                    'rounded-lg border px-3 py-2.5 text-13',
                    r.outcome === 'failed'
                      ? 'border-red-5 bg-red-2 text-red-11'
                      : 'border-primary-4 bg-primary-2 text-gray-13',
                  )}
                >
                  <b>
                    {r.outcome === 'failed'
                      ? t`Why it stopped`
                      : t`Why it was sent for review`}
                  </b>
                  <div>{r.outcomeReason}</div>
                </div>
              ) : null}

              <Section title={t`Details`}>
                <KeyValues
                  rows={[
                    [t`Done by`, row.actorName || row.actorEmail || t`System`],
                    [t`Email`, row.actorEmail],
                    [t`On`, row.targetName || row.targetId],
                    [t`Type`, row.targetType],
                    [t`Agent`, row.agent],
                    [t`Started by`, r?.startedBy || r?.triggerType],
                    [t`Subject`, r ? r.subjectName || r.subjectId : undefined],
                  ]}
                />
              </Section>

              {changes.length > 0 ? (
                <Section title={t`What changed`}>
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
                            <td
                              className='py-1.5 text-gray-10'
                              colSpan={2}
                            >{t`Too large to keep, changed`}</td>
                          ) : (
                            <>
                              <td className='py-1.5 pr-3 text-gray-10 line-through'>
                                {show(c.old)}
                              </td>
                              <td className='py-1.5 text-green-11'>
                                {show(c.new)}
                              </td>
                            </>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </Section>
              ) : null}

              {r && r.stepList.length > 0 ? (
                <Section
                  hint={t`click a step to see the evidence`}
                  title={t`Steps`}
                >
                  <div className='flex flex-col gap-1.5'>
                    {r.stepList.map((s) => (
                      <StepRow key={`${s.seq}-${s.name}`} step={s} />
                    ))}
                  </div>
                </Section>
              ) : row.runId && run.isError ? (
                <div className='text-12 text-gray-9'>
                  {t`The run's steps are no longer kept (older than the live period) or were not recorded.`}
                </div>
              ) : null}
            </div>
          ) : (
            <div className='flex flex-col gap-5'>
              <Section title={t`Technical`}>
                <KeyValues
                  rows={[
                    [t`Action`, row.action],
                    [t`Category`, row.category],
                    [t`Severity`, row.severity],
                    [t`Source`, detail.data?.source],
                    [t`IP address`, detail.data?.ipAddress],
                    [
                      t`Request`,
                      detail.data?.httpMethod
                        ? `${detail.data.httpMethod} ${detail.data.path ?? ''}`
                        : undefined,
                    ],
                    [
                      t`Status code`,
                      detail.data?.statusCode != null
                        ? String(detail.data.statusCode)
                        : undefined,
                    ],
                    [
                      t`Time taken`,
                      formatDuration(detail.data?.durationMs) || undefined,
                    ],
                    [t`Model`, r?.model],
                    [
                      t`Tokens`,
                      r?.inputTokens != null || r?.outputTokens != null
                        ? t`${tokensIn} in, ${tokensOut} out`
                        : undefined,
                    ],
                    [t`Agent version`, r?.agentVersion],
                    [t`Error code`, r?.errorCode],
                    [t`Run id`, row.runId],
                    [t`Correlation id`, detail.data?.correlationId],
                    [t`Entry id`, row.id],
                  ]}
                />
              </Section>
              {context && Object.keys(context).length > 0 ? (
                <Section title={t`More`}>
                  <pre className='overflow-x-auto rounded-lg bg-gray-2 p-3 text-12 text-gray-12'>
                    {JSON.stringify(context, null, 2)}
                  </pre>
                </Section>
              ) : null}
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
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
  rows,
}: {
  rows: Array<[string, string | null | undefined]>
}) {
  const shown = rows.filter(([, v]) => v != null && v !== '')
  if (shown.length === 0) return <div className='text-13 text-gray-9'>-</div>
  return (
    <dl className='grid grid-cols-[150px_1fr] gap-x-4 gap-y-1.5 text-13'>
      {shown.map(([k, v]) => (
        <div className='contents' key={k}>
          <dt className='text-gray-10'>{k}</dt>
          <dd className='min-w-0 break-words text-gray-13'>{v}</dd>
        </div>
      ))}
    </dl>
  )
}

function Section({
  children,
  hint,
  title,
}: {
  children: React.ReactNode
  hint?: string
  title: string
}) {
  return (
    <section>
      <h4 className='mb-2 text-12 font-semibold tracking-wide text-gray-10 uppercase'>
        {title}
        {hint ? (
          <span className='ml-2 font-normal tracking-normal text-gray-9 normal-case'>
            {hint}
          </span>
        ) : null}
      </h4>
      {children}
    </section>
  )
}

const STEP_ICON: Record<string, { cls: string; icon: string }> = {
  done: { cls: 'bg-green-3 text-green-11', icon: 'lucide:check' },
  failed: { cls: 'bg-red-3 text-red-11', icon: 'lucide:x' },
  review: { cls: 'bg-orange-3 text-orange-11', icon: 'lucide:triangle-alert' },
  skipped: { cls: 'bg-gray-3 text-gray-10', icon: 'lucide:minus' },
}

function StepRow({ step }: { step: AuditRunStep }) {
  const [open, setOpen] = useState(false)
  const look = STEP_ICON[step.status] ?? STEP_ICON.done
  const evidence = step.evidence ? Object.entries(step.evidence) : []
  const canOpen = evidence.length > 0 || Boolean(step.errorMessage)
  return (
    <div className='flex gap-2.5'>
      <span
        className={cn(
          'mt-1 grid h-5 w-5 shrink-0 place-items-center rounded-full',
          look.cls,
        )}
      >
        <Icon icon={look.icon} width={12} />
      </span>
      <div
        role={canOpen ? 'button' : undefined}
        className={cn(
          'min-w-0 flex-1 rounded-lg border border-gray-3 px-3 py-2',
          canOpen && 'cursor-pointer hover:border-gray-5',
          step.status === 'review' && 'border-orange-5 bg-orange-1',
        )}
        onClick={() => canOpen && setOpen((v) => !v)}
      >
        <div className='flex items-baseline gap-2'>
          <span className='font-medium text-gray-13'>{step.name}</span>
          {step.summary ? (
            <span className='truncate text-12 text-gray-10'>
              {step.summary}
            </span>
          ) : null}
          <span className='ml-auto shrink-0 text-12 text-gray-9 tabular-nums'>
            {formatDuration(step.durationMs)}
          </span>
        </div>
        {open ? (
          <div className='mt-2 border-t border-gray-3 pt-2 text-12'>
            {step.errorMessage ? (
              <div className='mb-1 text-red-11'>{step.errorMessage}</div>
            ) : null}
            {evidence.length > 0 ? (
              <dl className='grid grid-cols-[160px_1fr] gap-x-3 gap-y-1'>
                {evidence.map(([k, v]) => (
                  <div className='contents' key={k}>
                    <dt className='text-gray-10'>{k.replace(/_/g, ' ')}</dt>
                    <dd className='break-words text-gray-13'>{show(v)}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}
