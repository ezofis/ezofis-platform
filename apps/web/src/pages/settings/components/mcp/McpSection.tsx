import type { ReactNode } from 'react'
import cn from '@/utils/cn'

interface Props {
  children: ReactNode
  title: string
  /** Buttons at the right of the heading. */
  actions?: ReactNode
  className?: string
  description?: string
  /** No padding around the body, for a table that runs edge to edge. */
  flush?: boolean
  testId?: string
}

/**
 * A titled card for one part of Settings > MCP: heading and one sentence on the
 * left, buttons on the right, the content below.
 */
export default function McpSection({
  actions,
  children,
  className,
  description,
  flush,
  testId,
  title,
}: Props) {
  return (
    <section
      aria-label={title}
      data-testid={testId}
      className={cn(
        'animate-in fade-in overflow-hidden rounded-xl border border-gray-4 bg-surface shadow-sm duration-300',
        className,
      )}
    >
      <header className='flex flex-wrap items-start justify-between gap-2 px-4 py-3'>
        <div className='min-w-0'>
          <h2 className='text-14 font-semibold text-gray-12'>{title}</h2>
          {description ? (
            <p className='text-12 text-gray-10'>{description}</p>
          ) : null}
        </div>
        {actions ? <div className='flex gap-2'>{actions}</div> : null}
      </header>
      <div className={flush ? 'border-t border-gray-4' : 'space-y-3 px-4 pb-4'}>
        {children}
      </div>
    </section>
  )
}
