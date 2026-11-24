import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useMemo, useState } from 'react'
import type { Option } from '@/types/option'
import {
  type AgentRunItem,
  listAgentRuns,
  retryAgentRun,
} from '@/api/v6/agentActivity'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import InputDate from '@/components/base/inputs/InputDate'
import InputSelect from '@/components/base/inputs/InputSelect'
import showToast from '@/components/base/toast/showToast'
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
  if (/fail|error|reject|timeout|stopped/.test(value)) return 'failed'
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
  return [
    words[0][0].toUpperCase() + words[0].slice(1),
    ...words.slice(1),
  ].join(' ')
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

/** "SUCCEEDED" → "Succeeded", "SUCCESS" → "Succeeded"; other values in sentence case. */
const pretty = (value: string) => {
  const lower = value.trim().toLowerCase()
  if (lower === 'success' || lower === 'sucess') return 'Succeeded'
  return lower ? lower[0].toUpperCase() + lower.slice(1) : value
}

/**
 * The run's result as the workflow saw it: Failed when the agent saved an error (for example the SFTP upload
 * failed), else how this agent's step ended in the request (Succeeded / Failed), or the agent call's own status
 * when the request history has no step for it.
 */
const resultOf = (run: AgentRunItem) =>
  run.failed && run.error ? 'Failed' : run.outcome || run.status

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
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [retried, setRetried] = useState<string[]>([])
  const [from, setFrom] = useState(() =>
    isoDay(new Date(Date.now() - 6 * 86400000)),
  )
  const [to, setTo] = useState(() => isoDay(new Date()))
  const [status, setStatus] = useState<'all' | StatusGroup>('all')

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

  const retry = useMutation({
    mutationFn: (instanceId: string) => retryAgentRun(workflowId, instanceId),
    onError: (err) =>
      showToast({
        message:
          err instanceof Error ? err.message : t`Could not retry this request.`,
        variant: 'error',
      }),
    onSuccess: (_, instanceId) => {
      setRetried((ids) => [...ids, instanceId])
      showToast({
        message: t`Retry started. Refresh in a minute to see the result.`,
        variant: 'success',
      })
      void queryClient.invalidateQueries({
        queryKey: ['agent-activity', 'runs', workflowId],
      })
    },
  })

  const stepColumns = useMemo(() => stepColumnsOf(runs), [runs])
  const shown = runs.filter(
    (run) => status === 'all' || groupOf(resultOf(run)) === status,
  )
  const succeeded = runs.filter(
    (run) => groupOf(resultOf(run)) === 'success',
  ).length
  const failed = runs.filter(
    (run) => groupOf(resultOf(run)) === 'failed',
  ).length
  // Extra columns only when some run has them (they come from the request's history).
  const hasStep = runs.some((run) => run.workflowStep)
  const hasDocumentType = runs.some((run) => run.documentType)
  const hasNext = runs.some((run) => run.nextStep || run.folder)
  // The Retry column only appears when some failed request can be run again.
  const hasRetry = runs.some((run) => run.canRetry)

  const statusOptions: Option[] = [
    { id: 'all', name: t`All results` },
    { id: 'success', name: t`Succeeded` },
    { id: 'failed', name: t`Failed or rejected` },
    { id: 'other', name: t`Other` },
  ]

  const stepStatus = (run: AgentRunItem, step: string) =>
    run.steps?.find((s) => s.name === step)?.status
  const stepError = (run: AgentRunItem, step: string) =>
    run.steps?.find((s) => s.name === step)?.error
  const ticketOf = (run: AgentRunItem) =>
    run.requestNo || (run.instanceId ? run.instanceId.slice(0, 8) : '')

  const exportCsv = () => {
    const cell = (value: null | number | string | undefined) =>
      `"${String(value ?? '').replace(/"/g, '""')}"`
    const header = [
      t`Started`,
      t`Request no`,
      t`Workflow step`,
      t`Result`,
      t`Document type`,
      t`Moved to`,
      ...stepColumns.map(stepLabel),
      t`Completed at`,
      t`Error`,
    ]
    const lines = shown.map((run) =>
      [
        new Date(run.startedAtUtc).toLocaleString(),
        ticketOf(run),
        run.workflowStep,
        pretty(resultOf(run)),
        run.documentType,
        [run.nextStep, run.folder].filter(Boolean).join(' · '),
        ...stepColumns.map((step) => stepStatus(run, step) ?? ''),
        run.finishedAtUtc ? new Date(run.finishedAtUtc).toLocaleString() : '',
        run.error ??
          run.errorType ??
          run.steps?.map((step) => step.error).find(Boolean) ??
          '',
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

  const stats: { group: 'all' | StatusGroup; label: string; value: number }[] =
    [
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
          <div className='max-h-[460px] [scrollbar-width:thin] overflow-auto'>
            <table className='w-full min-w-max border-collapse text-left text-13'>
              <thead className='sticky top-0 z-[1] bg-gray-1'>
                <tr className='border-b border-gray-3 align-bottom text-11 font-semibold tracking-wide text-gray-10 uppercase'>
                  <th className='px-4 py-3 whitespace-nowrap'>{t`Started`}</th>
                  <th className='px-4 py-3 whitespace-nowrap'>{t`Request no`}</th>
                  {hasStep ? (
                    <th className='px-4 py-3 whitespace-nowrap'>
                      {t`Workflow step`}
                    </th>
                  ) : null}
                  <th className='px-4 py-3 whitespace-nowrap'>{t`Result`}</th>
                  {hasDocumentType ? (
                    <th className='px-4 py-3 whitespace-nowrap'>
                      {t`Document type`}
                    </th>
                  ) : null}
                  {hasNext ? (
                    <th className='px-4 py-3 whitespace-nowrap'>{t`Moved to`}</th>
                  ) : null}
                  {stepColumns.map((step) => (
                    <th
                      className='min-w-[96px] px-4 py-3 leading-tight'
                      key={step}
                    >
                      {stepLabel(step)}
                    </th>
                  ))}
                  <th className='px-4 py-3 whitespace-nowrap'>{t`Completed at`}</th>
                  {hasRetry ? <th className='px-4 py-3' /> : null}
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
                    <td className='px-4 py-2.5'>
                      {run.instanceId ? (
                        <button
                          title={t`Open this request`}
                          type='button'
                          className={cn(
                            'cursor-pointer rounded-md bg-blue-3 px-1.5 py-0.5 text-12 font-medium text-blue-11 transition-colors hover:bg-blue-4 active:scale-95',
                            !run.requestNo && 'font-mono',
                          )}
                          onClick={() =>
                            void navigate({
                              search: {
                                processId: run.instanceId ?? undefined,
                                workflowId,
                              },
                              to: '/requests',
                            })
                          }
                        >
                          {ticketOf(run)}
                        </button>
                      ) : (
                        <span className='text-gray-8'>—</span>
                      )}
                    </td>
                    {hasStep ? (
                      <td className='px-4 py-2.5 text-gray-12'>
                        {run.workflowStep || (
                          <span className='text-gray-8'>—</span>
                        )}
                      </td>
                    ) : null}
                    <td className='px-4 py-2.5'>
                      <StatusText
                        status={resultOf(run)}
                        title={
                          run.error ??
                          (run.outcome
                            ? `${t`Agent call`}: ${run.status}`
                            : run.errorType)
                        }
                      />
                      {run.failed && run.error ? (
                        <p
                          className='max-w-[280px] truncate text-11 text-red-11'
                          title={run.error}
                        >
                          {run.error}
                        </p>
                      ) : null}
                    </td>
                    {hasDocumentType ? (
                      <td className='px-4 py-2.5 text-gray-12'>
                        {run.documentType || (
                          <span className='text-gray-8'>—</span>
                        )}
                      </td>
                    ) : null}
                    {hasNext ? (
                      <td className='px-4 py-2.5 text-gray-12'>
                        {run.nextStep ? (
                          <span className='flex items-center gap-1'>
                            <Icon
                              className='size-3.5 text-gray-9'
                              name='lucide:arrow-right'
                            />
                            {run.nextStep}
                          </span>
                        ) : (
                          <span className='text-gray-8'>—</span>
                        )}
                        {run.folder ? (
                          <span
                            className='flex items-center gap-1 text-11 text-gray-10'
                            title={t`SFTP folder`}
                          >
                            <Icon className='size-3' name='lucide:folder' />
                            {run.folder}
                          </span>
                        ) : null}
                      </td>
                    ) : null}
                    {stepColumns.map((step) => (
                      <td className='px-4 py-2.5' key={step}>
                        <StatusText
                          status={stepStatus(run, step)}
                          title={stepError(run, step)}
                        />
                      </td>
                    ))}
                    <td className='px-4 py-2.5 text-gray-11'>
                      {formatWhen(run.finishedAtUtc)}
                    </td>
                    {hasRetry ? (
                      <td className='px-4 py-2.5'>
                        {run.canRetry && run.instanceId ? (
                          <Button
                            color='gray'
                            icon='lucide:rotate-ccw'
                            label={t`Retry`}
                            size='xs'
                            title={t`Run this request again from this step`}
                            variant='outline'
                            disabled={
                              retried.includes(run.instanceId) ||
                              (retry.isPending &&
                                retry.variables === run.instanceId)
                            }
                            loading={
                              retry.isPending &&
                              retry.variables === run.instanceId
                            }
                            onClick={() =>
                              run.instanceId && retry.mutate(run.instanceId)
                            }
                          />
                        ) : null}
                      </td>
                    ) : null}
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

/** A status as plain text (red when it failed); a dash when the run never reached that step. */
function StatusText({
  status,
  title,
}: {
  status?: null | string
  title?: null | string
}) {
  if (!status) return <span className='text-gray-8'>—</span>
  return (
    <span
      className={groupOf(status) === 'failed' ? 'text-red-11' : 'text-gray-12'}
      title={title ?? undefined}
    >
      {pretty(status)}
    </span>
  )
}
