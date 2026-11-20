import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import type { Option } from '@/types/option'
import { type AgentRunItem, listAgentRuns } from '@/api/v6/agentActivity'
import Icon from '@/components/base/icon/Icon'
import InputDate from '@/components/base/inputs/InputDate'
import InputSelect from '@/components/base/inputs/InputSelect'
import cn from '@/utils/cn'

interface Props {
  agentName: string
  workflowId: string
  /** The popup header's Download button calls this. */
  exportRef?: { current: (() => void) | null }
}

type StatusGroup = 'failed' | 'other' | 'success'

const MAX_DAYS = 31
/** Popups sit at z 30000; pickers and lists here must open above it. */
const ABOVE_MODAL = 30010

const groupOf = (status: string): StatusGroup => {
  const value = status.toLowerCase()
  if (['done', 'ok', 'succeeded', 'success'].includes(value)) return 'success'
  if (/fail|error|reject|timeout/.test(value)) return 'failed'
  return 'other'
}

const STYLE: Record<StatusGroup, { dot: string; text: string }> = {
  failed: { dot: 'bg-red-9', text: 'text-red-11' },
  other: { dot: 'bg-orange-9', text: 'text-orange-11' },
  success: { dot: 'bg-green-9', text: 'text-green-11' },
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

const formatWhen = (utc: null | string) =>
  utc
    ? new Date(utc).toLocaleString([], {
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        month: 'short',
        second: '2-digit',
      })
    : '—'

/** "extract_invoice" → "Extract invoice". */
const stepLabel = (step: string) => {
  const words = step.split('_').filter(Boolean)
  if (!words.length) return step
  return [words[0][0].toUpperCase() + words[0].slice(1), ...words.slice(1)].join(' ')
}

/** Every step seen in these runs, in the order the agent runs them (first appearance). */
const stepColumnsOf = (runs: AgentRunItem[]) => {
  const columns: string[] = []
  for (const run of runs) {
    for (const step of run.steps ?? []) {
      if (!columns.includes(step.name)) {
        // Keep the agent's order: put a new step right after the step it follows in this run.
        const index = (run.steps ?? []).findIndex((s) => s.name === step.name)
        const before = index > 0 ? run.steps[index - 1].name : null
        const at = before ? columns.indexOf(before) + 1 : 0
        columns.splice(at > 0 ? at : columns.length, 0, step.name)
      }
    }
  }
  return columns
}

/** A status as plain text (red when it failed); a dash when the run never reached that step. */
function StatusText({ status }: { status?: string }) {
  if (!status) return <span className='text-gray-8'>—</span>
  return (
    <span className={groupOf(status) === 'failed' ? 'text-red-11' : 'text-gray-12'}>
      {status}
    </span>
  )
}

/**
 * One agent's tab in the Agent Activity report: its runs in this workflow by date (up to 31 days). Each step of
 * the agent is a column with that step's status, then the time the run completed.
 */
export default function AgentRunsView({
  agentName,
  exportRef,
  workflowId,
}: Props) {
  const { t } = useLingui()
  const [from, setFrom] = useState(() =>
    isoDay(new Date(Date.now() - 6 * 86400000)),
  )
  const [to, setTo] = useState(() => isoDay(new Date()))
  const [status, setStatus] = useState<'all' | StatusGroup>('all')

  const days = from && to ? daysBetween(from, to) : 0
  const rangeError = !from || !to
    ? t`Choose both dates.`
    : days < 1
      ? t`The end date is before the start date.`
      : days > MAX_DAYS
        ? t`Choose at most ${MAX_DAYS} days.`
        : null

  const {
    data: runs = [],
    error,
    isFetching,
  } = useQuery({
    enabled: !rangeError,
    queryKey: ['agent-activity', 'runs', workflowId, agentName, from, to],
    queryFn: () =>
      listAgentRuns(
        workflowId,
        agentName,
        new Date(`${from}T00:00:00`).toISOString(),
        new Date(`${to}T23:59:59.999`).toISOString(),
      ),
  })

  const stepColumns = useMemo(() => stepColumnsOf(runs), [runs])
  const shown = runs.filter(
    (run) => status === 'all' || groupOf(run.status) === status,
  )
  const succeeded = runs.filter((run) => groupOf(run.status) === 'success').length
  const failed = runs.filter((run) => groupOf(run.status) === 'failed').length

  const statusOptions: Option[] = [
    { id: 'all', name: t`All results` },
    { id: 'success', name: t`Succeeded` },
    { id: 'failed', name: t`Failed or rejected` },
    { id: 'other', name: t`Other` },
  ]

  const stepStatus = (run: AgentRunItem, step: string) =>
    run.steps?.find((s) => s.name === step)?.status

  const exportCsv = () => {
    const cell = (value: null | number | string | undefined) =>
      `"${String(value ?? '').replace(/"/g, '""')}"`
    const header = [
      t`Started`,
      t`Ticket`,
      t`Result`,
      ...stepColumns.map(stepLabel),
      t`Completed at`,
      t`Error`,
    ]
    const lines = shown.map((run) =>
      [
        new Date(run.startedAtUtc).toLocaleString(),
        run.instanceId,
        run.status,
        ...stepColumns.map((step) => stepStatus(run, step) ?? ''),
        run.finishedAtUtc ? new Date(run.finishedAtUtc).toLocaleString() : '',
        run.errorType,
      ]
        .map(cell)
        .join(','),
    )
    const blob = new Blob(
      ['﻿' + [header.map(cell).join(','), ...lines].join('\r\n')],
      { type: 'text/csv;charset=utf-8' },
    )
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `agent-activity-${agentName}-${from}-to-${to}.csv`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  if (exportRef) exportRef.current = rangeError ? null : exportCsv

  const stats: { group: 'all' | StatusGroup; label: string; value: number }[] = [
    { group: 'all', label: t`Runs`, value: runs.length },
    { group: 'success', label: t`Succeeded`, value: succeeded },
    { group: 'failed', label: t`Failed or rejected`, value: failed },
  ]

  return (
    <div className='flex flex-col gap-4'>
      <div className='grid items-end gap-3 md:grid-cols-3'>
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
          options={statusOptions}
          value={statusOptions.find((o) => o.id === status) ?? null}
          onChange={(option) =>
            setStatus((option?.id as 'all' | StatusGroup) ?? 'all')
          }
        />
      </div>

      {rangeError ? <p className='text-12 text-red-11'>{rangeError}</p> : null}

      <div className='grid grid-cols-3 gap-3'>
        {stats.map((stat) => {
          const active = status === stat.group
          return (
            <button
              key={stat.label}
              type='button'
              className={cn(
                'flex flex-col items-start gap-0.5 rounded-xl border px-4 py-3 text-left transition-colors',
                active
                  ? 'border-primary-9/45 bg-primary-2'
                  : 'border-gray-3 bg-surface hover:border-gray-4',
              )}
              onClick={() => setStatus(stat.group)}
            >
              <span className='text-2xl font-semibold text-gray-12'>
                {isFetching ? '–' : stat.value}
              </span>
              <span className='flex items-center gap-1.5 text-12 text-gray-10'>
                {stat.group !== 'all' ? (
                  <span
                    className={cn('size-2 rounded-full', STYLE[stat.group].dot)}
                  />
                ) : null}
                {stat.label}
              </span>
            </button>
          )
        })}
      </div>

      <div className='overflow-hidden rounded-xl border border-gray-3'>
        {isFetching ? (
          <div className='space-y-2 p-4'>
            {[0, 1, 2, 3].map((i) => (
              <div className='h-9 animate-pulse rounded-lg bg-gray-2' key={i} />
            ))}
          </div>
        ) : error ? (
          <p className='px-4 py-8 text-center text-13 text-red-11'>
            {error instanceof Error
              ? error.message
              : t`Could not load the agent runs.`}
          </p>
        ) : shown.length === 0 ? (
          <div className='flex flex-col items-center gap-2 px-4 py-10 text-center'>
            <Icon className='size-8 text-gray-7' name='lucide:inbox' />
            <p className='text-13 font-medium text-gray-12'>
              {t`No runs in this range`}
            </p>
            <p className='text-12 text-gray-10'>
              {t`Try a wider date range or another filter.`}
            </p>
          </div>
        ) : (
          <div className='max-h-[460px] overflow-auto [scrollbar-width:thin]'>
            <table className='w-full min-w-max border-collapse text-left text-13'>
              <thead className='sticky top-0 z-[1] bg-gray-1'>
                <tr className='border-b border-gray-3 align-bottom text-11 font-semibold tracking-wide text-gray-10 uppercase'>
                  <th className='px-4 py-3 whitespace-nowrap'>{t`Started`}</th>
                  <th className='px-4 py-3 whitespace-nowrap'>{t`Ticket`}</th>
                  <th className='px-4 py-3 whitespace-nowrap'>{t`Result`}</th>
                  {stepColumns.map((step) => (
                    <th
                      className='min-w-[96px] px-4 py-3 leading-tight'
                      key={step}
                    >
                      {stepLabel(step)}
                    </th>
                  ))}
                  <th className='px-4 py-3 whitespace-nowrap'>{t`Completed at`}</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((run) => (
                  <tr
                    className='border-b border-gray-3/60 whitespace-nowrap transition-colors last:border-b-0 hover:bg-gray-1'
                    key={run.id}
                    title={run.errorType ?? undefined}
                  >
                    <td className='px-4 py-2.5 text-gray-11'>
                      {formatWhen(run.startedAtUtc)}
                    </td>
                    <td
                      className='px-4 py-2.5 font-mono text-12 text-gray-11'
                      title={run.instanceId ?? undefined}
                    >
                      {run.instanceId ? run.instanceId.slice(0, 8) : '—'}
                    </td>
                    <td className='px-4 py-2.5'>
                      <StatusText status={run.status} />
                    </td>
                    {stepColumns.map((step) => (
                      <td className='px-4 py-2.5' key={step}>
                        <StatusText status={stepStatus(run, step)} />
                      </td>
                    ))}
                    <td className='px-4 py-2.5 text-gray-11'>
                      {formatWhen(run.finishedAtUtc)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <p className='text-right text-12 text-gray-10'>
        {t`Showing ${shown.length} of ${runs.length} · ${days} days`}
      </p>
    </div>
  )
}
