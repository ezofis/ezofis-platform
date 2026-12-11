import type { MessageDescriptor } from '@lingui/core'
import { useLingui } from '@lingui/react/macro'
import { useEffect, useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import cn from '@/utils/cn'

const STEP_MS = 1400

/** While the AI works: one step after another, about what was asked. The last one stays until the answer is in. */
export function TableChatThinking({ steps }: { steps: MessageDescriptor[] }) {
  const { i18n, t } = useLingui()
  const [elapsed, setElapsed] = useState(0)

  useEffect(() => {
    const started = Date.now()
    const timer = setInterval(() => setElapsed(Date.now() - started), 200)
    return () => clearInterval(timer)
  }, [])

  const current = Math.min(steps.length - 1, Math.floor(elapsed / STEP_MS))
  const seconds = Math.floor(elapsed / 1000)

  return (
    <div className='agent-chat-in flex gap-3 text-14 leading-6'>
      <AiBrandIcon alt='' className='mt-0.5 size-5 shrink-0 animate-pulse' />
      <ul className='flex min-w-0 flex-1 flex-col gap-1.5'>
        {steps.slice(0, current + 1).map((step, index) => {
          const isCurrent = index === current
          return (
            <li className='agent-chat-in flex items-start gap-2' key={index}>
              <span
                role={isCurrent ? 'status' : undefined}
                className={cn(
                  'min-w-0 break-words',
                  isCurrent ? 'text-shade-loading font-medium' : 'text-gray-10',
                )}
              >
                {i18n._(step)}
                {isCurrent ? '…' : null}
              </span>
              {isCurrent && seconds > 1 ? (
                <span
                  className='shrink-0 text-12 leading-6 text-gray-10 tabular-nums'
                  aria-hidden
                >
                  {t`${seconds}s`}
                </span>
              ) : null}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** Above an answer: how the AI got to it, opened with a click. */
export function TableChatThought({
  seconds,
  steps,
}: {
  seconds: number
  steps: string[]
}) {
  const { t } = useLingui()
  const [isOpen, setIsOpen] = useState(false)
  return (
    <div>
      <button
        aria-expanded={isOpen}
        className='flex items-center gap-1 rounded text-13 leading-6 text-gray-11 transition-colors hover:text-gray-12 focus-visible:outline-2 focus-visible:outline-primary-8'
        type='button'
        onClick={() => setIsOpen(!isOpen)}
      >
        {t`Thought for ${seconds}s`}
        <Icon
          className={cn('size-3.5 transition-transform', isOpen && 'rotate-90')}
          name='lucide:chevron-right'
        />
      </button>
      {isOpen ? (
        <ul className='agent-chat-in mt-2 flex flex-col gap-1.5 border-l-2 border-primary-6 pl-4 text-13 leading-5 text-gray-11'>
          {steps.map((step, index) => (
            <li className='break-words' key={index}>
              {step}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
