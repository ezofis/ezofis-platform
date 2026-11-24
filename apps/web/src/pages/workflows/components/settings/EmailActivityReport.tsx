import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useMemo, useRef, useState } from 'react'
import type { Option } from '@/types/option'
import { agentDisplayName, sortAgents } from '@/api/v6/agentActivity'
import {
  type EmailActivityItem,
  listEmailActivity,
  reprocessEmailActivity,
} from '@/api/v6/emailIntake'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import InputDate from '@/components/base/inputs/InputDate'
import InputSelect from '@/components/base/inputs/InputSelect'
import Modal from '@/components/base/Modal'
import Tab from '@/components/base/tabs/Tab'
import Tabs from '@/components/base/tabs/Tabs'
import showToast from '@/components/base/toast/showToast'
import cn from '@/utils/cn'
import AgentRunsView from './AgentRunsView'

interface PopupProps {
  /** Agents with runs in this workflow (technical names, e.g. "ap"); each gets a tab. */
  agents: string[]
  /** The workflow has a connected mailbox: show the Email tab. */
  hasEmail: boolean
  opened: boolean
  workflowId: string
  workflowName?: string
  onClose: () => void
}

type ResultGroup = 'created' | 'failed' | 'progress' | 'saved' | 'skipped'

interface ViewProps {
  /** The popup's header Download button calls this; the view then hides its own Export button. */
  exportRef?: { current: (() => void) | null }
  /** Workflow chosen when the report opens; null or missing = all workflows. */
  initialWorkflowId?: null | string
  /** False when the caller draws its own title (the Agent Activity popup). */
  showHeader?: boolean
  /** Shows a close button (popup use). */
  onClose?: () => void
}

const MAX_DAYS = 31

/** Popups sit at z 30000; the date pickers and lists in this one must open above it. */
const ABOVE_MODAL = 30010

/** The status text the API writes, grouped for the filters and colours. */
const groupOf = (status: string): ResultGroup => {
  const value = status.toLowerCase()
  if (value.startsWith('tickets created')) return 'created'
  if (value.startsWith('skipped')) return 'skipped'
  if (value.includes('failed')) return 'failed'
  if (value.startsWith('saved only')) return 'saved'
  return 'progress'
}

const GROUP_STYLE: Record<ResultGroup, { dot: string; text: string }> = {
  created: { dot: 'bg-green-9', text: 'text-green-11' },
  failed: { dot: 'bg-red-9', text: 'text-red-11' },
  progress: { dot: 'bg-primary-9', text: 'text-primary-11' },
  saved: { dot: 'bg-gray-8', text: 'text-gray-11' },
  skipped: { dot: 'bg-orange-9', text: 'text-orange-11' },
}

const isoDay = (date: Date) => {
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
  return local.toISOString().slice(0, 10)
}

const daysBetween = (from: string, to: string) =>
  Math.round(
    (new Date(`${to}T00:00:00`).getTime() -
      new Date(`${from}T00:00:00`).getTime()) /
      86400000,
  ) + 1

const formatWhen = (utc: string) =>
  new Date(utc).toLocaleString([], {
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    month: 'short',
  })

/**
 * Agent Activity popup (Settings › Workflows › agent icon): one tab per agent for this workflow. Email shows
 * what happened to each incoming email; more agents (AP agent, …) get their own tab.
 */
export default function EmailActivityReport({
  agents,
  hasEmail,
  opened,
  workflowId,
  workflowName,
  onClose,
}: PopupProps) {
  const { t } = useLingui()
  // One tab per agent that has a log for this workflow: Email first, then each AI agent.
  const tabs = [
    ...(hasEmail ? ['email'] : []),
    ...sortAgents(agents).map((a) => `agent:${a}`),
  ]
  const [tab, setTab] = useState(tabs[0] ?? 'email')
  const exportRef = useRef<(() => void) | null>(null)
  return (
    <Modal
      className='flex max-h-[90dvh] flex-col'
      opened={opened}
      width='calc(100vw - 64px)'
      onClose={onClose}
    >
      {opened ? (
        <div className='flex max-h-[90dvh] min-h-[320px] flex-col'>
          <div className='flex items-center gap-3 border-b border-gray-4 px-6 py-4'>
            <Icon
              className='size-5 text-accent-primary'
              name='fluent:bot-sparkle-24-regular'
            />
            <div className='min-w-0 flex-1'>
              <div className='text-15 font-semibold text-gray-12'>
                {t`Agent Activity`}
              </div>
              {workflowName ? (
                <div className='truncate text-12 text-gray-10'>
                  {workflowName}
                </div>
              ) : null}
            </div>
            <IconButton
              aria-label={t`Download Excel`}
              color='gray'
              icon='lucide:download'
              tooltip={t`Download Excel`}
              variant='ghost'
              onClick={() => exportRef.current?.()}
            />
            <IconButton
              aria-label={t`Close`}
              color='gray'
              icon='lucide:x'
              variant='ghost'
              onClick={onClose}
            />
          </div>

          <div className='border-b border-gray-4 px-6'>
            <Tabs
              color='primary'
              value={tab}
              onChange={(value) => setTab(value || tabs[0])}
            >
              {tabs.map((key) =>
                key === 'email' ? (
                  <Tab
                    icon='lucide:mail'
                    key={key}
                    label={t`Email`}
                    value={key}
                  />
                ) : (
                  <Tab
                    icon='fluent:bot-sparkle-24-regular'
                    key={key}
                    label={agentDisplayName(key.slice('agent:'.length))}
                    value={key}
                  />
                ),
              )}
            </Tabs>
          </div>

          <div className='min-h-0 flex-1 overflow-y-auto p-6'>
            {tab === 'email' ? (
              <EmailActivityReportView
                exportRef={exportRef}
                initialWorkflowId={workflowId}
                key='email'
                showHeader={false}
              />
            ) : (
              <AgentRunsView
                agentName={tab.slice('agent:'.length)}
                exportRef={exportRef}
                key={tab}
                workflowId={workflowId}
              />
            )}
          </div>
        </div>
      ) : null}
    </Modal>
  )
}

/**
 * Admin report of what happened to each email that came into the tenant's workflows (Email intake): pick a date
 * range (up to 31 days), filter by workflow, result and mailbox, export to CSV, and open one email for its rule,
 * tickets and timeline. Used by Settings › Email intake log and by the popup above.
 */
export function EmailActivityReportView({
  exportRef,
  initialWorkflowId,
  showHeader = true,
  onClose,
}: ViewProps) {
  const { t } = useLingui()
  const workflowFilter = initialWorkflowId || 'all'
  const [from, setFrom] = useState(() =>
    isoDay(new Date(Date.now() - 6 * 86400000)),
  )
  const [to, setTo] = useState(() => isoDay(new Date()))
  const [result, setResult] = useState<'all' | ResultGroup>('all')
  const [mailbox, setMailbox] = useState('all')

  const days = from && to ? daysBetween(from, to) : 0
  const rangeError =
    !from || !to
      ? t`Choose both dates.`
      : days < 1
        ? t`The end date is before the start date.`
        : days > MAX_DAYS
          ? t`Choose at most ${MAX_DAYS} days.`
          : null

  const {
    data: rows = [],
    error,
    isFetching,
  } = useQuery({
    enabled: !rangeError,
    queryKey: ['email-intake', 'activity', workflowFilter, from, to],
    queryFn: () =>
      listEmailActivity(
        new Date(`${from}T00:00:00`).toISOString(),
        new Date(`${to}T23:59:59.999`).toISOString(),
        workflowFilter === 'all' ? null : workflowFilter,
      ),
  })

  const groupLabel: Record<ResultGroup, string> = {
    created: t`Created`,
    failed: t`Failed`,
    progress: t`In progress`,
    saved: t`Saved only`,
    skipped: t`Skipped`,
  }

  const mailboxes = useMemo(
    () =>
      [
        ...new Set(rows.map((row) => row.mailbox).filter(Boolean)),
      ].sort() as string[],
    [rows],
  )
  const shown = rows.filter(
    (row) =>
      (result === 'all' || groupOf(row.status) === result) &&
      (mailbox === 'all' || row.mailbox === mailbox),
  )
  const count = (group: ResultGroup) =>
    rows.filter((row) => groupOf(row.status) === group).length
  const ticketsCreated = rows.reduce((sum, row) => sum + row.ticketsCreated, 0)

  const resultOptions: Option[] = [
    { id: 'all', name: t`All results` },
    { id: 'created', name: groupLabel.created },
    { id: 'skipped', name: groupLabel.skipped },
    { id: 'failed', name: groupLabel.failed },
    { id: 'saved', name: groupLabel.saved },
    { id: 'progress', name: groupLabel.progress },
  ]
  const mailboxOptions: Option[] = [
    { id: 'all', name: t`All mailboxes` },
    ...mailboxes.map((name) => ({ id: name, name })),
  ]

  const exportCsv = () => {
    const cell = (value: null | number | string | undefined) =>
      `"${String(value ?? '').replace(/"/g, '""')}"`
    const header = [
      t`Received`,
      t`From`,
      t`Subject`,
      t`Mailbox`,
      t`Result`,
      t`Tickets created`,
      t`Request numbers`,
      t`Attachments`,
      t`Decision`,
      t`Error`,
    ]
    const lines = shown.map((row) =>
      [
        new Date(row.receivedAtUtc).toLocaleString(),
        row.from,
        row.subject,
        row.mailbox,
        row.status,
        row.ticketsCreated,
        requestNumbers(row).join(', '),
        row.attachments,
        row.decision,
        row.error,
      ]
        .map(cell)
        .join(','),
    )
    // The BOM makes Excel read the file as UTF-8.
    const blob = new Blob(
      ['﻿' + [header.map(cell).join(','), ...lines].join('\r\n')],
      { type: 'text/csv;charset=utf-8' },
    )
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `mail-activity-report-${from}-to-${to}.csv`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  if (exportRef) exportRef.current = rangeError ? null : exportCsv

  const stats: { group: 'all' | ResultGroup; label: string; value: number }[] =
    [
      { group: 'all', label: t`Emails received`, value: rows.length },
      { group: 'created', label: t`Tickets created`, value: ticketsCreated },
      { group: 'skipped', label: t`Skipped`, value: count('skipped') },
      {
        group: 'failed',
        label: t`Failed`,
        value: count('failed'),
      },
    ]

  return (
    <div className='flex flex-col gap-4'>
      {showHeader ? (
        <div className='flex items-start justify-between gap-4'>
          <div className='flex items-start gap-3'>
            <span className='flex size-10 shrink-0 items-center justify-center rounded-xl bg-primary-3 text-primary-9'>
              <Icon className='size-5' name='lucide:chart-column' />
            </span>
            <div>
              <h2 className='text-xl font-semibold text-gray-12'>
                {t`Mail Activity Report`}
              </h2>
              <p className='mt-0.5 text-sm text-gray-11'>
                {t`What happened to each email that came into your workflows.`}
              </p>
            </div>
          </div>
          {onClose ? (
            <button
              aria-label={t`Close`}
              className='rounded-md p-1 text-gray-10 hover:bg-gray-2 hover:text-gray-12'
              type='button'
              onClick={onClose}
            >
              <Icon className='size-5' name='lucide:x' />
            </button>
          ) : null}
        </div>
      ) : null}

      <>
        <div
          className={cn(
            'grid items-end gap-3',
            exportRef
              ? 'md:grid-cols-4'
              : 'md:grid-cols-[1fr_1fr_1fr_1fr_auto]',
          )}
        >
          <InputDate
            label={t`From`}
            maxDate={to || undefined}
            popoverProps={{ zIndex: ABOVE_MODAL }}
            value={from}
            onChange={(value) => setFrom(value ?? '')}
          />
          <InputDate
            label={t`To`}
            maxDate={isoDay(new Date())}
            minDate={from || undefined}
            popoverProps={{ zIndex: ABOVE_MODAL }}
            value={to}
            onChange={(value) => setTo(value ?? '')}
          />
          <InputSelect
            dropdownZIndex={ABOVE_MODAL}
            label={t`Result`}
            options={resultOptions}
            value={resultOptions.find((o) => o.id === result) ?? null}
            onChange={(option) =>
              setResult((option?.id as 'all' | ResultGroup) ?? 'all')
            }
          />
          <InputSelect
            dropdownZIndex={ABOVE_MODAL}
            label={t`Mailbox`}
            options={mailboxOptions}
            value={mailboxOptions.find((o) => o.id === mailbox) ?? null}
            onChange={(option) => setMailbox(String(option?.id ?? 'all'))}
          />
          {exportRef ? null : (
            <Button
              color='gray'
              disabled={isFetching || Boolean(rangeError)}
              icon='lucide:download'
              label={t`Export`}
              size='md'
              variant='outline'
              onClick={exportCsv}
            />
          )}
        </div>

        {rangeError ? (
          <p className='text-12 text-red-11'>{rangeError}</p>
        ) : null}

        <div className='grid grid-cols-2 gap-3 md:grid-cols-4'>
          {stats.map((stat) => {
            const active = result === stat.group
            return (
              <button
                key={stat.group}
                type='button'
                className={cn(
                  'flex flex-col items-start gap-0.5 rounded-xl border px-4 py-3 text-left transition-colors',
                  active
                    ? 'border-primary-9/45 bg-primary-2'
                    : 'border-gray-3 bg-surface hover:border-gray-4',
                )}
                onClick={() => setResult(stat.group)}
              >
                <span className='text-2xl font-semibold text-gray-12'>
                  {isFetching ? '–' : stat.value}
                </span>
                <span className='flex items-center gap-1.5 text-12 text-gray-10'>
                  {stat.group !== 'all' ? (
                    <span
                      className={cn(
                        'size-2 rounded-full',
                        GROUP_STYLE[stat.group].dot,
                      )}
                    />
                  ) : null}
                  {stat.label}
                </span>
              </button>
            )
          })}
        </div>

        <div className='overflow-hidden rounded-xl border border-gray-3'>
          <div className='grid grid-cols-[150px_minmax(0,1.2fr)_minmax(0,1.6fr)_130px_140px] gap-3 border-b border-gray-3 bg-gray-1 px-4 py-2.5 text-11 font-semibold tracking-wide text-gray-10 uppercase'>
            <span>{t`Received`}</span>
            <span>{t`From`}</span>
            <span>{t`Subject`}</span>
            <span>{t`Result`}</span>
            <span className='text-right'>{t`Tickets`}</span>
          </div>
          <div className='max-h-[360px] [scrollbar-width:thin] overflow-y-auto'>
            {isFetching ? (
              <div className='space-y-2 p-4'>
                {[0, 1, 2, 3].map((i) => (
                  <div
                    className='h-9 animate-pulse rounded-lg bg-gray-2'
                    key={i}
                  />
                ))}
              </div>
            ) : error ? (
              <p className='px-4 py-8 text-center text-13 text-red-11'>
                {error instanceof Error
                  ? error.message
                  : t`Could not load the email activity.`}
              </p>
            ) : shown.length === 0 ? (
              <div className='flex flex-col items-center gap-2 px-4 py-10 text-center'>
                <Icon className='size-8 text-gray-7' name='lucide:inbox' />
                <p className='text-13 font-medium text-gray-12'>
                  {t`No emails in this range`}
                </p>
                <p className='text-12 text-gray-10'>
                  {t`Try a wider date range or another filter.`}
                </p>
              </div>
            ) : (
              shown.map((row) => (
                <ActivityRow
                  key={row.folder}
                  label={groupLabel[groupOf(row.status)]}
                  row={row}
                />
              ))
            )}
          </div>
        </div>

        <p className='text-right text-12 text-gray-10'>
          {t`Showing ${shown.length} of ${rows.length} · ${days} days`}
        </p>
      </>
    </div>
  )
}

function ActivityRow({
  label,
  row,
}: {
  label: string
  row: EmailActivityItem
}) {
  const { t } = useLingui()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const style = GROUP_STYLE[groupOf(row.status)]
  // Reprocess only shows on an email that failed (all or some of its tickets).
  const canReprocess = groupOf(row.status) === 'failed'
  const reprocess = useMutation({
    mutationFn: () => reprocessEmailActivity(row.workflowId, row.folder),
    onError: (err) =>
      showToast({
        message:
          err instanceof Error
            ? err.message
            : t`Could not reprocess this email.`,
        variant: 'error',
      }),
    onSuccess: ({ queued }) => {
      showToast({
        message: t`Reprocess started: ${queued} ticket(s) queued again.`,
        variant: 'success',
      })
      void queryClient.invalidateQueries({
        queryKey: ['email-intake', 'activity'],
      })
    },
  })
  return (
    <div
      className='grid w-full grid-cols-[150px_minmax(0,1.2fr)_minmax(0,1.6fr)_130px_140px] items-center gap-3 border-b border-gray-3/60 px-4 py-2.5 text-left text-13 last:border-b-0'
      title={row.error ?? row.decision ?? undefined}
    >
      <span className='text-gray-11'>{formatWhen(row.receivedAtUtc)}</span>
      <span className='truncate text-gray-12'>{row.from || '—'}</span>
      <span className='truncate text-gray-12'>
        {row.subject || t`(no subject)`}
      </span>
      <span className={cn('flex items-center gap-1.5 font-medium', style.text)}>
        <span className={cn('size-2 shrink-0 rounded-full', style.dot)} />
        {label}
      </span>
      <span className='flex flex-wrap justify-end gap-1 text-right font-medium text-gray-12'>
        {row.requests?.length
          ? row.requests.map((request) => (
              <button
                className='cursor-pointer rounded-md bg-blue-3 px-1.5 py-0.5 text-12 text-blue-11 transition-colors hover:bg-blue-4 active:scale-95'
                key={request.instanceId}
                title={t`Open this request`}
                type='button'
                onClick={() =>
                  void navigate({
                    search: {
                      processId: request.instanceId,
                      workflowId: row.workflowId,
                    },
                    to: '/requests',
                  })
                }
              >
                {request.requestNo || t`Open`}
              </button>
            ))
          : row.ticketsCreated}
        {canReprocess ? (
          <Button
            color='gray'
            disabled={reprocess.isPending || reprocess.isSuccess}
            icon='lucide:rotate-ccw'
            label={t`Reprocess`}
            loading={reprocess.isPending}
            size='xs'
            title={t`Start this email's failed tickets again`}
            variant='outline'
            onClick={() => reprocess.mutate()}
          />
        ) : null}
      </span>
    </div>
  )
}

/** Request numbers of the tickets an email started (for the CSV). */
const requestNumbers = (row: EmailActivityItem) =>
  (row.requests ?? []).map((request) => request.requestNo ?? request.instanceId)
