import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { getRequestSlaLive, type SlaLiveTimer } from '@/api/v6/workflowSla'
import Icon from '@/components/base/icon/Icon'
import Tooltip from '@/components/base/Tooltip'
import WorkflowSlaReportModal, {
  type SlaTab,
} from '@/pages/workflows/components/WorkflowSlaReportModal'
import cn from '@/utils/cn'
import { parseUtcDate } from '@/utils/utcDate'
import useNowTicker from '../utils/useNowTicker'

interface Props {
  /** The request's current stage (block id): only its response SLA counts. */
  activityId?: null | string
  instanceId?: null | string
  /** Shown in the popup under the title. */
  requestLabel?: string
  /** icon: a round timer icon with the countdown in its tooltip; pill: the countdown as text. */
  variant?: 'icon' | 'pill'
  workflowId?: null | string
}

const dueMs = (timer: SlaLiveTimer) =>
  parseUtcDate(timer.dueAtUtc)?.getTime() ?? Number.NaN

/** 1d 2h, 3h 05m, 12m 09s, 45s. */
const formatSpan = (ms: number) => {
  const total = Math.max(0, Math.floor(ms / 1000))
  const days = Math.floor(total / 86400)
  const hours = Math.floor((total % 86400) / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  if (days > 0) return `${days}d ${hours}h ${pad(mins)}m`
  if (hours > 0) return `${hours}h ${pad(mins)}m ${pad(secs)}s`
  if (mins > 0) return `${mins}m ${pad(secs)}s`
  return `${secs}s`
}

/**
 * The request's SLA on its current stage (response) or on the whole request (resolution): a live
 * countdown to the next deadline, or how long ago it was missed. Click it for the request's SLA timeline.
 */
const RequestSlaBadge = ({
  activityId,
  instanceId,
  requestLabel,
  variant = 'pill',
  workflowId,
}: Props) => {
  const { t } = useLingui()
  const [opened, setOpened] = useState(false)
  const enabled = Boolean(workflowId && instanceId)
  const { data } = useQuery({
    enabled,
    queryKey: ['workflow-sla', 'live', workflowId, instanceId],
    refetchInterval: 60_000,
    staleTime: 30_000,
    queryFn: () =>
      getRequestSlaLive({ instanceId: instanceId!, workflowId: workflowId! }),
  })

  // Response timers of other stages belong to steps already done.
  const relevant = useMemo(
    () =>
      (data ?? []).filter(
        (timer) =>
          timer.scope === 'resolution' ||
          !activityId ||
          timer.activityId === activityId,
      ),
    [activityId, data],
  )
  const next = useMemo(
    () =>
      relevant
        .filter((timer) => timer.status === 'pending')
        .sort((a, b) => dueMs(a) - dueMs(b))[0],
    [relevant],
  )
  const lastMissed = useMemo(
    () =>
      relevant
        .filter((timer) => timer.status === 'fired')
        .sort((a, b) => dueMs(b) - dueMs(a))[0],
    [relevant],
  )

  const now = useNowTicker(Boolean(next || lastMissed))
  if (!next && !lastMissed) return null

  const nextLeft = next ? dueMs(next) - now : Number.NaN
  const counting = next && nextLeft > 0
  // Within the last hour the countdown turns orange; a missed deadline is red.
  const tone = counting ? (nextLeft < 3_600_000 ? 'orange' : 'blue') : 'red'
  const shown = counting ? next : (next ?? lastMissed)!
  const span = counting ? formatSpan(nextLeft) : formatSpan(now - dueMs(shown))
  const scopeLabel =
    shown.scope === 'response' ? t`Response SLA` : t`Resolution SLA`
  const slaName = shown.slaName
  const tooltip = counting
    ? t`${scopeLabel} (${slaName}) due in ${span}`
    : t`${scopeLabel} (${slaName}) missed ${span} ago`
  const initialTab: SlaTab = shown.scope

  const open = (e: React.MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
    setOpened(true)
  }

  const trigger =
    variant === 'icon' ? (
      <Tooltip content={tooltip} position='bottom'>
        <button
          aria-label={tooltip}
          type='button'
          className={cn(
            'relative inline-flex size-7 shrink-0 items-center justify-center rounded-full border transition-all hover:scale-105 active:scale-95',
            tone === 'blue' &&
              'border-blue-5 bg-blue-2 text-blue-11 hover:bg-blue-3',
            tone === 'orange' &&
              'border-orange-5 bg-orange-2 text-orange-11 hover:bg-orange-3',
            tone === 'red' &&
              'border-red-5 bg-red-2 text-red-11 hover:bg-red-3',
          )}
          onClick={open}
        >
          {/* A soft pulse while the deadline is close or already missed. */}
          {tone !== 'blue' ? (
            <span
              className={cn(
                'absolute inset-0 animate-ping rounded-full opacity-30',
                tone === 'orange' ? 'bg-orange-6' : 'bg-red-6',
              )}
            />
          ) : null}
          <Icon
            className='relative size-3.5'
            name={counting ? 'lucide:timer' : 'lucide:alarm-clock-off'}
          />
        </button>
      </Tooltip>
    ) : (
      <button
        aria-label={tooltip}
        title={tooltip}
        type='button'
        className={cn(
          'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-medium tabular-nums transition-colors active:scale-95',
          tone === 'blue' &&
            'border-blue-4 bg-blue-2 text-blue-11 hover:bg-blue-3',
          tone === 'orange' &&
            'border-orange-4 bg-orange-2 text-orange-11 hover:bg-orange-3',
          tone === 'red' && 'border-red-4 bg-red-2 text-red-11 hover:bg-red-3',
        )}
        onClick={open}
      >
        <Icon
          className='size-3'
          name={counting ? 'lucide:timer' : 'lucide:alarm-clock-off'}
        />
        <span>{counting ? t`SLA ${span}` : t`SLA overdue ${span}`}</span>
      </button>
    )

  return (
    <>
      {trigger}
      {opened ? (
        <div
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <WorkflowSlaReportModal
            focusStageId={activityId}
            initialTab={initialTab}
            instanceId={instanceId}
            opened={opened}
            workflowId={workflowId ?? null}
            workflowName={requestLabel}
            onClose={() => setOpened(false)}
          />
        </div>
      ) : null}
    </>
  )
}

export default RequestSlaBadge
