import type { ReactNode } from 'react'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'

interface Props {
  icon: string
  title: ReactNode
  /** Shown at the right of the title, e.g. a switch. */
  action?: ReactNode
  children?: ReactNode
  description?: ReactNode
  iconClassName?: string
  testId?: string
}

/**
 * One setting as a card, the same look as the Users / Groups rows of a manual step: an icon, a title and a description, the
 * control on the right or below. Put cards inside a `SettingsSection` with `variant='premium'`.
 */
export default function SettingCard({
  action,
  children,
  description,
  icon,
  iconClassName = 'text-purple-10',
  testId,
  title,
}: Props) {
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
