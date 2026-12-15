import { type ReactNode, useContext, useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import { InsideFlatSection, SectionsBare } from './SettingsSection'

interface Props {
  icon: string
  title: ReactNode
  /** Shown at the right of the title, e.g. a switch. */
  action?: ReactNode
  children?: ReactNode
  description?: ReactNode
  iconClassName?: string
  /** Set to open or close the card from outside (Agents tabs); leave out to let the card keep its own state. */
  open?: boolean
  /** One short line under the title, e.g. "None yet" or "4 on" (Agents tabs only). */
  status?: ReactNode
  testId?: string
  onOpenChange?: (open: boolean) => void
}

/**
 * One setting as a card, the same look as the Users / Groups rows of a manual step: an icon, a title and a description, the
 * control on the right or below. Put cards inside a `SettingsSection` with `variant='premium'`.
 * In the Agents tabs (flat sections) the card gets its own look: a tinted icon tile, a bold title with a status line and the
 * description in readable size, since there the card is the whole section.
 */
export default function SettingCard({
  action,
  children,
  description,
  icon,
  iconClassName = 'text-purple-10',
  open: controlledOpen,
  status,
  testId,
  title,
  onOpenChange,
}: Props) {
  const tile = useContext(SectionsBare)
  const section = useContext(InsideFlatSection)
  const [ownOpen, setOwnOpen] = useState(true)
  const open = controlledOpen ?? ownOpen
  const setOpen = (next: boolean) => {
    setOwnOpen(next)
    onOpenChange?.(next)
  }
  if (tile)
    return (
      <div
        className='animate-in fade-in rounded-xl border border-gray-3 bg-surface p-4'
        data-testid={testId}
      >
        <div className='flex items-center justify-between gap-3'>
          <button
            aria-expanded={open}
            className='group flex min-w-0 flex-1 items-center gap-3 rounded-lg text-left outline-none focus-visible:ring-2 focus-visible:ring-primary-7'
            type='button'
            onClick={() => setOpen(!open)}
          >
            <span className='flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary-3 text-primary-11 transition-colors group-hover:bg-primary-4'>
              <Icon className='size-4' name={icon} />
            </span>
            <span className='flex min-w-0 flex-1 flex-col'>
              <span className='text-14 font-semibold text-gray-13'>
                {title}
              </span>
              {status ? (
                <span className='text-12 text-gray-10'>{status}</span>
              ) : null}
            </span>
            <Icon
              name='lucide:chevron-down'
              className={cn(
                'size-4 shrink-0 text-gray-9 transition-transform duration-200 group-hover:text-gray-12',
                open ? 'rotate-180' : '',
              )}
            />
          </button>
          {action}
        </div>
        <div className='flex flex-col gap-3 pt-3'>
          {description ? (
            <p className='text-13 leading-snug text-gray-11'>{description}</p>
          ) : null}
          {children ? (
            <div className={cn('space-y-2', open ? '' : 'hidden')}>
              {children}
            </div>
          ) : null}
        </div>
      </div>
    )
  if (section !== null) {
    // Already in a card: a plain group, its title only when it adds something.
    const repeats =
      typeof title === 'string' && singular(section).endsWith(singular(title))
    return (
      <div className='flex flex-col gap-2' data-testid={testId}>
        {!repeats || action ? (
          <div className='flex items-center justify-between gap-3'>
            <div className='flex min-w-0 flex-col gap-0.5'>
              {!repeats ? (
                <span className='text-13 font-semibold text-wf-ink'>
                  {title}
                </span>
              ) : null}
              {description ? (
                <span className='text-12 text-wf-body'>{description}</span>
              ) : null}
            </div>
            {action}
          </div>
        ) : description ? (
          <span className='text-12 text-wf-body'>{description}</span>
        ) : null}
        {children ? (
          <div className='flex flex-col gap-2'>{children}</div>
        ) : null}
      </div>
    )
  }
  return (
    <div
      className='animate-in fade-in space-y-3 rounded-xl bg-surface p-4 shadow-sm transition-shadow duration-200 hover:shadow-md'
      data-testid={testId}
    >
      <div className='flex items-center justify-between gap-3'>
        <div className='flex min-w-0 items-center gap-2.5'>
          <Icon
            className={cn('h-4 w-4 shrink-0 stroke-[2]', iconClassName)}
            name={icon}
          />
          <div className='flex min-w-0 flex-col space-y-1'>
            <span className='text-13 font-medium text-gray-12'>{title}</span>
            {description ? (
              <span className='text-11 leading-tight text-gray-9'>
                {description}
              </span>
            ) : null}
          </div>
        </div>
        {action}
      </div>
      {children ? <div className='space-y-2'>{children}</div> : null}
    </div>
  )
}

const singular = (s: string) => s.trim().toLowerCase().replace(/s$/, '')
