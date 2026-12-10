import type { ReactNode } from 'react'
import cn from '@/utils/cn'
import { InsideFlatSection } from '../settings/common/SettingsSection'
import HelpHint from './HelpHint'

interface Props {
  children: ReactNode
  title: string
  /** Shown at the right of the title, e.g. an Edit or "+ Add" button. */
  action?: ReactNode
  description?: string
  /** Names the card for "Fix it", which scrolls to it and highlights it. */
  fixId?: string
  /** Help text behind the "?" next to the title. */
  hint?: string
  /** Kept for callers; the design's cards have no title icon. */
  icon?: string
}

/**
 * One titled group of settings inside a NodePanelShell tab, as in the design
 * spec: white, 1px line border, radius 12, padding 16, gap 12.
 */
export default function PanelCard({
  action,
  children,
  description,
  fixId,
  hint,
  title,
}: Props) {
  return (
    <section
      className='animate-in fade-in slide-in-from-bottom-1 flex shrink-0 flex-col gap-3 rounded-xl border border-wf-line bg-surface p-4 text-wf-ink duration-200'
      data-fix-id={fixId}
    >
      <div className='flex flex-col gap-1.5'>
        <div
          className={cn(
            'flex items-center gap-1.5',
            action ? 'min-h-[30px]' : '',
          )}
        >
          <h3 className='text-14 font-semibold text-wf-ink'>{title}</h3>
          {hint ? <HelpHint label={title} text={hint} /> : null}
          <span className='flex-1' />
          {action}
        </div>
        {description ? (
          <p className='text-12 text-wf-body'>{description}</p>
        ) : null}
      </div>
      <InsideFlatSection.Provider value={title}>
        {children}
      </InsideFlatSection.Provider>
    </section>
  )
}
