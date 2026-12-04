import type { ReactNode } from 'react'
import Icon from '@/components/base/icon/Icon'

interface Props {
  children: ReactNode
  title: string
  description?: string
  icon?: string
}

/** One titled group of settings inside a NodePanelShell tab. */
export default function PanelCard({
  children,
  description,
  icon,
  title,
}: Props) {
  return (
    <section className='animate-in fade-in slide-in-from-bottom-1 flex shrink-0 flex-col gap-3 rounded-xl border border-gray-3 bg-surface p-4 duration-200'>
      <div className='flex items-start gap-2.5'>
        {icon ? (
          <Icon className='mt-0.5 size-4 shrink-0 text-primary-9' name={icon} />
        ) : null}
        <div className='flex flex-col gap-0.5'>
          <h3 className='text-14 font-semibold text-gray-13'>{title}</h3>
          {description ? (
            <p className='text-12 text-gray-10'>{description}</p>
          ) : null}
        </div>
      </div>
      {children}
    </section>
  )
}
