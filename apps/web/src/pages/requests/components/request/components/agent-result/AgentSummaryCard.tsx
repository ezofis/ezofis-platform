import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import type { InstanceAgentRun } from '@/api/v6/agentRuns'
import Button from '@/components/base/button/Button'
import Tooltip from '@/components/base/Tooltip'
import { useAgentRerunRunning } from '@/pages/requests/hooks/useAgentRerun'
import cn from '@/utils/cn'
import { chipForRun, isRunActive } from './agentResultModel'

const toneClass = {
  danger: 'text-red-11 bg-red-2 border-red-3',
  info: 'text-orange-10 bg-orange-2 border-orange-3',
  neutral: 'text-gray-10 bg-gray-2 border-gray-3',
  success:
    'text-[var(--primary-10)] bg-[var(--primary-2)] border-[var(--primary-3)]',
  warning: 'text-orange-11 bg-orange-2 border-orange-3',
} as const

type Props = {
  /** With `instanceId`: lets the card show a re-run of this node that is running in the background. */
  activityId?: string
  color?: string
  icon?: string
  instanceId?: number | string
  label: string
  /** The ticket is on this node and no run has been stored yet. */
  pending?: boolean
  run?: InstanceAgentRun
  /** Shows a "Run again" button, for a finished step the request still waits on. */
  onRunAgain?: () => void
}

/**
 * Summary card of a generic Agent node, same shell as the legacy cards in
 * AgentSummaryBoxes: node label, status chip from the run's display chip, and
 * the run's one-line insight.
 */
const AgentSummaryCard = ({
  activityId,
  color,
  icon,
  instanceId,
  label,
  pending,
  run,
  onRunAgain,
}: Props) => {
  const { t } = useLingui()
  const env = run?.run
  const rerunning = useAgentRerunRunning(instanceId, activityId)
  const working = pending || isRunActive(env)
  const active = working || rerunning
  const chip = env
    ? chipForRun(env)
    : {
        label: pending ? t`Processing` : t`Pending`,
        tone: pending ? 'info' : 'neutral',
      }
  const value = env?.display?.insight || env?.insight || env?.summary || ''
  const statusLabel = rerunning
    ? t`Re-running`
    : active && env
      ? t`Processing`
      : chip.label
  const tone = active ? 'info' : chip.tone
  return (
    <div className='relative flex min-w-0 flex-1 cursor-default flex-col gap-1.5 overflow-hidden rounded-xl border border-gray-3 bg-surface p-2.5 text-left select-none'>
      <div className='flex w-full flex-wrap items-center justify-between gap-1'>
        <div
          className='flex shrink-0 items-center justify-center rounded p-1.5'
          style={{
            backgroundColor: color ? `${color}15` : 'var(--gray-2)',
            color: color || 'var(--gray-11)',
          }}
        >
          <Icon className='h-4 w-4' icon={icon || 'lucide:cpu'} aria-hidden />
        </div>
        <div
          className={cn(
            'shrink-0 rounded-md border px-2 py-0.5 text-[9px] font-semibold tracking-wide',
            toneClass[tone as keyof typeof toneClass],
          )}
        >
          {statusLabel}
        </div>
      </div>
      <div className='mt-0.5 flex w-full min-w-0 flex-col gap-0.5'>
        <span className='truncate text-[11px] leading-none font-semibold tracking-tight text-[var(--gray-11)]'>
          {label}
        </span>
        {working && !rerunning ? (
          <div
            className='mt-1 h-4 w-4/5 animate-pulse rounded bg-gray-3'
            aria-hidden
          />
        ) : (
          <Tooltip
            className='w-full max-w-full'
            content={value}
            disabled={!value}
          >
            <div
              aria-busy={rerunning}
              className={cn(
                'w-full truncate text-[13px] leading-tight font-semibold text-[var(--gray-13)]',
                rerunning && 'opacity-60',
              )}
            >
              {value || '---'}
            </div>
          </Tooltip>
        )}
      </div>
      {onRunAgain && !active ? (
        <Button
          color='gray'
          icon='lucide:refresh-cw'
          label={t`Run again`}
          size='xs'
          variant='outline'
          onClick={onRunAgain}
        />
      ) : null}
    </div>
  )
}

export default AgentSummaryCard
