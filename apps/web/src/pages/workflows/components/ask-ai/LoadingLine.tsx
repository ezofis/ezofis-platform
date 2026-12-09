import { useEffect, useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import AiBrandIcon from '@/components/common/AiBrandIcon'

/**
 * EZOFIS AI at work: one line whose text moves on to the next step every
 * `every` ms and stays on the last one (or starts again with `loop`).
 */
export default function LoadingLine({
  every = 2200,
  loop = false,
  steps,
}: {
  every?: number
  loop?: boolean
  steps: string[]
}) {
  const [at, setAt] = useState(0)
  useEffect(() => {
    const id = setInterval(
      () =>
        setAt((n) =>
          loop ? (n + 1) % steps.length : Math.min(n + 1, steps.length - 1),
        ),
      every,
    )
    return () => clearInterval(id)
  }, [every, loop, steps.length])

  return (
    <div
      aria-live='polite'
      className='flex items-center gap-2.5 text-13 text-gray-11'
    >
      <span className='flex size-6 shrink-0 items-center justify-center rounded-md bg-wf-ai-tint'>
        <AiBrandIcon
          className='size-3.5 animate-pulse'
          variant='outline-teal'
        />
      </span>
      <span className='animate-in fade-in duration-300' key={at}>
        {steps[at]}
      </span>
      <Icon
        className='size-3.5 animate-spin text-wf-ai-text'
        name='lucide:loader-circle'
      />
    </div>
  )
}
