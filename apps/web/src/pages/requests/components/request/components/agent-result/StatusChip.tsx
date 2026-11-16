import type { AgentChip, AgentTone } from '@/api/v6/agentRuns'
import cn from '@/utils/cn'

const toneClass: Record<AgentTone, string> = {
  danger: 'bg-red-3 text-red-11',
  info: 'bg-blue-3 text-blue-11',
  neutral: 'bg-gray-3 text-gray-12',
  success: 'bg-green-3 text-green-11',
  warning: 'bg-orange-3 text-orange-11',
}

const dotClass: Record<AgentTone, string> = {
  danger: 'bg-red-9',
  info: 'bg-blue-9',
  neutral: 'bg-gray-9',
  success: 'bg-green-9',
  warning: 'bg-orange-9',
}

/** Status chip: colour never carries the meaning alone (dot + text label). */
const StatusChip = ({
  chip,
  className,
  size = 'sm',
}: {
  chip: AgentChip
  className?: string
  size?: 'md' | 'sm'
}) => (
  <span
    data-tone={chip.tone}
    className={cn(
      'inline-flex max-w-full items-center gap-1.5 rounded-full font-medium',
      size === 'md' ? 'px-3 py-1 text-13' : 'px-2 py-0.5 text-12',
      toneClass[chip.tone],
      className,
    )}
  >
    <span
      className={cn('size-1.5 shrink-0 rounded-full', dotClass[chip.tone])}
      aria-hidden
    />
    <span className='truncate'>{chip.label}</span>
  </span>
)

export default StatusChip
