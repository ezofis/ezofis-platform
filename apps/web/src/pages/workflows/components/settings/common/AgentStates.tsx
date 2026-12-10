import type { ReactNode } from 'react'
import { useLingui } from '@lingui/react/macro'
import Icon from '@/components/base/icon/Icon'
import Skeleton from '@/components/base/Skeleton'

/** A friendly empty state: an icon and one or two plain sentences, not a bare grey line. */
export function AgentEmpty({
  children,
  icon = 'lucide:inbox',
}: {
  children: ReactNode
  icon?: string
}) {
  return (
    <div className='flex items-center gap-3 rounded-lg border border-dashed border-gray-5 bg-gray-2 px-3 py-3'>
      <span className='flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface text-gray-9'>
        <Icon className='size-4' name={icon} />
      </span>
      <p className='text-13 leading-5 text-gray-11'>{children}</p>
    </div>
  )
}

/** Placeholder rows while a section loads. The label stays for screen readers. */
export function AgentLoading({ label }: { label?: string }) {
  const { t } = useLingui()
  return (
    <div className='space-y-2' role='status'>
      <span className='sr-only'>{label ?? t`Loading...`}</span>
      <Skeleton className='h-10 rounded-lg' />
      <Skeleton className='h-10 rounded-lg' />
    </div>
  )
}
