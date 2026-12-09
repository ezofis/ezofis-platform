import type { ReactNode } from 'react'
import cn from '@/utils/cn'

export type StepTagTone =
  'ai' | 'brand' | 'error' | 'neutral' | 'success' | 'warning'

const tone: Record<StepTagTone, string> = {
  ai: 'bg-wf-brand-tint text-wf-brand-deep',
  brand: 'bg-wf-brand-tint text-wf-brand',
  error: 'bg-wf-error-bg text-wf-error',
  neutral: 'bg-wf-neutral-bg text-wf-neutral',
  success: 'bg-wf-success-bg text-wf-success',
  warning: 'bg-wf-warning-bg text-wf-warning',
}

/** The design's small pill (Edited, Built-in, Added, Needed...): 11px semibold, status colours. */
export default function StepTag({
  children,
  className,
  color = 'neutral',
}: {
  children: ReactNode
  className?: string
  color?: StepTagTone
}) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center rounded-full px-[7px] py-px text-11 font-semibold whitespace-nowrap',
        tone[color],
        className,
      )}
    >
      {children}
    </span>
  )
}
