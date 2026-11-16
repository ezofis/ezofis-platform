import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import type { AgentLiveStep } from '@/api/v6/agentRuns'
import cn from '@/utils/cn'
import { formatElapsed } from './formatElapsed'

type Props = {
  icon?: string
  /** Name of the working step, e.g. "FTL Qualify". */
  name: string
  /** When the run started (server time); the header's clock counts from it, never below zero. */
  startedAt?: string | null
  /** Finished steps (with their duration) followed by the current one. Empty: the run is just starting. */
  steps: AgentLiveStep[]
}

/**
 * The "<name> is working · 12s" header and the tick/spinner activity list of a generic Agent step that is running: same look as the
 * legacy Qualifier's, fed by the steps the agents service has stored so far. Finished steps are ticked with their duration; the last
 * line (kind "current") has the spinner and a clock that counts from when this page first saw it, so the browser's and the server's clocks
 * never have to agree.
 */
/** The panel shows at most this many lines: the newest ones. Older lines roll out, so a long run never grows into a long page. */
export const MAX_VISIBLE_LINES = 4

const AgentActivityList = ({ icon, name, startedAt, steps }: Props) => {
  const { t } = useLingui()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  // When this page first saw the current line (its label and the number of finished steps identify it).
  const currentKey = `${steps.length}:${steps[steps.length - 1]?.label ?? ''}`
  const [seenAt, setSeenAt] = useState(() => Date.now())
  useEffect(() => {
    setSeenAt(Date.now())
  }, [currentKey])

  const started = startedAt ? Date.parse(startedAt) : NaN
  const total = Number.isNaN(started) ? null : Math.max(0, now - started)
  const lines =
    steps.length > 0 ? steps : [{ kind: 'current', label: t`Starting` }]
  const offset = Math.max(0, lines.length - MAX_VISIBLE_LINES)
  const visible = lines.slice(offset)

  return (
    <div
      aria-live='polite'
      className='flex flex-col gap-3 text-left'
      data-testid='agent-activity'
    >
      <div className='flex min-w-0 items-center gap-2'>
        <span className='flex size-7 shrink-0 items-center justify-center rounded-lg bg-[var(--primary-2)] text-[var(--primary-11)]'>
          <Icon className='size-4' icon={icon || 'lucide:cpu'} aria-hidden />
        </span>
        <span className='min-w-0 truncate text-sm font-semibold text-gray-12'>
          {name}
        </span>
        <span className='shrink-0 text-sm text-gray-9'>{t`is working`}</span>
        {total !== null ? (
          <span className='shrink-0 text-xs text-gray-9 tabular-nums'>
            · {formatElapsed(total)}
          </span>
        ) : null}
      </div>
      <ol className='ml-3.5 flex max-h-44 flex-col overflow-hidden border-l border-gray-4 py-0.5 pl-4'>
        {visible.map((step, index) => {
          const isCurrent = index === visible.length - 1
          const ms = isCurrent ? Math.max(0, now - seenAt) : (step.ms ?? null)
          return (
            <li
              className='relative flex min-w-0 items-start gap-2 py-1.5'
              data-state={isCurrent ? 'current' : 'done'}
              key={`${offset + index}-${step.label}`}
            >
              <span
                className={cn(
                  'absolute top-1.5 -left-[25px] flex size-[18px] items-center justify-center rounded-full ring-4 ring-[var(--surface-primary)]',
                  isCurrent
                    ? 'bg-[var(--primary-3)] text-[var(--primary-11)]'
                    : 'bg-[var(--green-3)] text-[var(--green-11)]',
                )}
              >
                <Icon
                  className={cn('size-3', isCurrent && 'animate-spin')}
                  icon={isCurrent ? 'tabler:loader-2' : 'tabler:check'}
                  aria-hidden
                />
              </span>
              <p className='min-w-0 text-[13px] leading-5'>
                <span
                  className={cn(
                    'break-words',
                    isCurrent
                      ? 'text-shade-loading font-medium'
                      : 'text-gray-10',
                  )}
                >
                  {step.label}
                  {isCurrent ? '…' : ''}
                </span>
                {ms !== null ? (
                  <span className='ml-2 text-xs text-gray-8 tabular-nums'>
                    {formatElapsed(ms)}
                  </span>
                ) : null}
              </p>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

export default AgentActivityList
