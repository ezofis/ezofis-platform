import type { ReactNode } from 'react'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'

interface Props {
  step: number
  title: string
  children?: ReactNode
  description?: string
  /** Dimmed and not usable, for a step that waits on an earlier one. */
  disabled?: boolean
  /** The step is complete: a green tick instead of the number. */
  done?: boolean
  /** Where the header is one big label for a switch, so the whole row toggles it. */
  headerAsLabel?: boolean
  /** At the right of the heading: a switch or a button. */
  trailing?: ReactNode
}

/** One numbered step of the organization set-up in Settings > MCP. */
export default function McpStepCard({
  children,
  description,
  disabled,
  done,
  headerAsLabel,
  step,
  title,
  trailing,
}: Props) {
  const Header = headerAsLabel ? 'label' : 'div'

  return (
    <section
      aria-disabled={disabled || undefined}
      aria-label={title}
      className={cn(
        'animate-in fade-in rounded-xl border border-gray-4 bg-surface p-4 shadow-sm transition-opacity duration-300',
        disabled && 'pointer-events-none opacity-50 select-none',
      )}
    >
      <Header
        className={cn(
          // Number, the title-and-description block and the control are all centred on one line: the middle
          // of the block, so they stay level whether the step has a description or not.
          'flex items-center justify-between gap-3',
          headerAsLabel && 'group cursor-pointer',
        )}
      >
        <span className='flex min-w-0 items-center gap-3'>
          <span
            aria-hidden='true'
            className={cn(
              'flex size-7 shrink-0 items-center justify-center rounded-full text-12 font-semibold',
              done ? 'bg-green-3 text-green-11' : 'bg-primary-9 text-white',
            )}
          >
            {done ? <Icon className='size-4' name='lucide:check' /> : step}
          </span>
          <span className='min-w-0'>
            {/* A clickable header (it toggles the switch) shows it on hover: the title turns to the brand colour. */}
            <h2 className='text-14 leading-5 font-semibold text-gray-12 transition-colors duration-200 group-hover:text-primary-11'>
              {title}
            </h2>
            {description ? (
              <span className='block text-12 leading-4.5 text-gray-10'>
                {description}
              </span>
            ) : null}
          </span>
        </span>
        {trailing ? (
          <span className='flex shrink-0 items-center'>{trailing}</span>
        ) : null}
      </Header>
      {children ? <div className='mt-3 space-y-3 pl-10'>{children}</div> : null}
    </section>
  )
}
