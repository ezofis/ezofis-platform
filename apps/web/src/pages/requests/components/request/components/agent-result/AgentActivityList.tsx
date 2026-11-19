import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import type { AgentLiveStep } from '@/api/v6/agentRuns'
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

/** The panel shows at most this many lines: the newest ones. Older lines roll out, so a long run never grows into a long page. */
export const MAX_VISIBLE_LINES = 4

/**
 * A running Agent step, shown as the agent talking to the user: its avatar and name with a live clock, the finished steps as small
 * ticked chat bubbles, and the current step as the agent's latest message with a typing indicator. The step labels come from the
 * agents service as they are. The current step's clock counts from when this page first saw it, so the browser's and the server's
 * clocks never have to agree.
 */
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
      className='flex flex-col gap-2.5 text-left'
      data-testid='agent-activity'
    >
      {/* Who is talking, and for how long. */}
      <div className='flex min-w-0 items-center gap-2.5'>
        <span className='relative flex size-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-[var(--primary-4)] to-[var(--primary-2)] text-[var(--primary-11)] shadow-sm'>
          <Icon className='size-4' icon={icon || 'lucide:cpu'} aria-hidden />
          <span className='absolute -right-0.5 -bottom-0.5 flex size-3 items-center justify-center rounded-full bg-[var(--surface-primary)]'>
            <span className='agent-chat-live size-2 rounded-full bg-[var(--green-9)]' />
          </span>
        </span>
        <div className='flex min-w-0 items-baseline gap-1.5'>
          <span className='min-w-0 truncate text-sm font-semibold text-gray-12'>
            {name}
          </span>
          <span className='shrink-0 text-xs text-gray-9'>{t`is working`}</span>
          {total !== null ? (
            <span className='shrink-0 text-xs text-gray-8 tabular-nums'>
              · {formatElapsed(total)}
            </span>
          ) : null}
        </div>
      </div>

      {/* The conversation: finished steps, then the agent's current message. */}
      <ol className='flex min-w-0 flex-col items-start gap-1.5 pl-[42px]'>
        {visible.map((step, index) => {
          const isCurrent = index === visible.length - 1
          if (!isCurrent) {
            return (
              <li
                className='agent-chat-in flex max-w-full min-w-0 items-start gap-2 rounded-2xl rounded-tl-md bg-gray-2 px-3 py-1.5'
                data-state='done'
                key={`${offset + index}-${step.label}`}
              >
                <Icon
                  className='mt-[3px] size-3.5 shrink-0 text-[var(--green-10)]'
                  icon='tabler:check'
                  aria-hidden
                />
                <span className='min-w-0 text-[13px] leading-5 break-words text-gray-11'>
                  {step.label}
                </span>
                {step.ms !== null && step.ms !== undefined ? (
                  <span className='mt-px shrink-0 text-[11px] leading-5 text-gray-8 tabular-nums'>
                    {formatElapsed(step.ms)}
                  </span>
                ) : null}
              </li>
            )
          }
          return (
            <li
              className='agent-chat-in flex max-w-full min-w-0 flex-col gap-1.5 rounded-2xl rounded-tl-md border border-[var(--primary-4)] bg-[var(--primary-2)] px-3.5 py-2.5 shadow-sm'
              data-state='current'
              key={`current-${currentKey}`}
            >
              <span className='agent-chat-reveal text-shade-loading text-[13px] leading-5 font-medium break-words'>
                {step.label}
              </span>
              <span className='flex items-center gap-2'>
                <span
                  aria-label={t`Working`}
                  className='flex items-center gap-1'
                  data-testid='agent-typing'
                  role='img'
                >
                  <span className='agent-typing-dot size-1.5 rounded-full bg-[var(--primary-9)]' />
                  <span className='agent-typing-dot size-1.5 rounded-full bg-[var(--primary-9)] [animation-delay:150ms]' />
                  <span className='agent-typing-dot size-1.5 rounded-full bg-[var(--primary-9)] [animation-delay:300ms]' />
                </span>
                <span className='text-[11px] text-gray-8 tabular-nums'>
                  {formatElapsed(Math.max(0, now - seenAt))}
                </span>
              </span>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

export default AgentActivityList
