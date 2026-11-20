import { useLingui } from '@lingui/react/macro'
import { useEffect, useMemo, useState } from 'react'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import cn from '@/utils/cn'

const STEP_MS = 1800

/**
 * Shown while an Agent node's stored result is being fetched: the AI mark, a short line that changes as it goes ("Opening the
 * Qualifier result", "Reading the findings", ...) with typing dots, and a faint outline of the result card. It loads a result
 * that already exists; it does not say the agent is running.
 */
const AgentResultLoading = ({ nodeName }: { nodeName: string }) => {
  const { t } = useLingui()
  const lines = useMemo(
    () => [
      nodeName ? t`Opening the ${nodeName} result` : t`Opening the result`,
      t`Reading the findings`,
      t`Checking the cited evidence`,
      t`Laying out the details`,
    ],
    [nodeName, t],
  )
  const [index, setIndex] = useState(0)

  useEffect(() => {
    const timer = window.setInterval(
      () => setIndex((i) => Math.min(i + 1, lines.length - 1)),
      STEP_MS,
    )
    return () => window.clearInterval(timer)
  }, [lines.length])

  return (
    <div
      aria-busy='true'
      className='animate-in fade-in flex flex-col gap-4 p-1 duration-300'
      data-testid='agent-result-loading'
    >
      <div className='flex items-center gap-3 rounded-xl border border-primary-3 bg-primary-1 px-4 py-3'>
        <span className='relative flex size-9 shrink-0 items-center justify-center'>
          <span className='absolute inset-0 animate-ping rounded-full bg-primary-3 opacity-60 motion-reduce:animate-none' />
          <span className='relative flex size-9 items-center justify-center rounded-full bg-primary-2'>
            <AiBrandIcon className='size-5 text-primary-9' />
          </span>
        </span>
        <div className='min-w-0 flex-1'>
          <p
            aria-live='polite'
            className='flex items-baseline text-13 font-semibold text-gray-12'
            role='status'
          >
            <span
              className='animate-in fade-in slide-in-from-bottom-1 truncate duration-500'
              key={index}
            >
              {lines[index]}
            </span>
            <span className='ml-0.5 inline-flex gap-0.5' aria-hidden>
              {[0, 1, 2].map((dot) => (
                <span
                  className='size-1 animate-bounce rounded-full bg-primary-9 motion-reduce:animate-none'
                  key={dot}
                  style={{ animationDelay: `${dot * 150}ms` }}
                />
              ))}
            </span>
          </p>
          <p className='mt-0.5 text-12 text-gray-10'>
            {t`The agent's answer appears here in a moment.`}
          </p>
        </div>
      </div>

      {/* Outline of the result card while it loads. */}
      <div
        className='flex flex-col gap-4 rounded-xl border border-gray-3 bg-surface-primary p-4'
        aria-hidden
      >
        <div className='flex items-start justify-between gap-4'>
          <div className='grid flex-1 grid-cols-1 gap-x-6 gap-y-2.5 sm:grid-cols-2'>
            {Array.from({ length: 4 }).map((_, i) => (
              <div className='flex items-center gap-2' key={i}>
                <span className='h-3 w-20 animate-pulse rounded bg-gray-3' />
                <span className='h-3 flex-1 animate-pulse rounded bg-gray-2' />
              </div>
            ))}
          </div>
          <span className='h-7 w-28 animate-pulse rounded-full bg-gray-3' />
        </div>
        <div className='flex flex-col gap-2'>
          <span className='h-3.5 w-24 animate-pulse rounded bg-gray-3' />
          {['w-full', 'w-11/12', 'w-4/5'].map((width) => (
            <span
              className={cn('h-3 animate-pulse rounded bg-gray-2', width)}
              key={width}
            />
          ))}
        </div>
        <div className='h-28 animate-pulse rounded-lg bg-gray-2' />
      </div>
    </div>
  )
}

export default AgentResultLoading
