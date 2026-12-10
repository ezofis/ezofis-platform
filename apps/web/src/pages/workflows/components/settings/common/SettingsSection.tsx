import { createContext, useContext, useState } from 'react'
import Icon from '@/components/base/icon/Icon'
import cn from '@/utils/cn'
import { isOnOpenTab, SectionTabsContext } from './SectionTabsContext'

/**
 * Sections start open inside this provider (the Agents module's tabs, where each
 * tab has one or two sections and a closed one looks empty). The workflow panel
 * does not use it, so its sections still start closed.
 */
export const SectionsOpenByDefault = createContext(false)

/**
 * Inside the step panel shell, sections are flat cards: always open, no
 * collapsing header (the design has no accordions there).
 */
export const SectionsFlat = createContext(false)

/**
 * Set to the section's title inside a flat section, so a SettingCard there
 * drops its own box (no card in a card) and its title when it repeats the
 * section's.
 */
export const InsideFlatSection = createContext<string | null>(null)

/**
 * Inside this provider a section shows just its content: no header row, no
 * open/close, no outer box. The Agents module's tabs use it, since the tab
 * itself is the title. The workflow step panel uses SectionsFlat instead.
 */
export const SectionsBare = createContext(false)

interface SectionProps {
  children: React.ReactNode
  icon: string
  isOpen: boolean
  title: string
  className?: string
  variant?: 'default' | 'premium'
  onToggle: () => void
}

export default function SettingsSection({
  children,
  className,
  icon,
  isOpen,
  title,
  variant = 'default',
  onToggle,
}: SectionProps) {
  const openByDefault = useContext(SectionsOpenByDefault)
  const activeTab = useContext(SectionTabsContext)
  const flat = useContext(SectionsFlat)
  const bare = useContext(SectionsBare)
  const [touched, setTouched] = useState(false)
  // In a tabbed panel each section is its own tab: no header, shown only there.
  if (activeTab !== null)
    return isOnOpenTab(activeTab, title) ? (
      <div className={cn('flex flex-col gap-3', className)}>{children}</div>
    ) : null
  if (flat)
    return (
      <section
        className={cn(
          'animate-in fade-in slide-in-from-bottom-1 flex shrink-0 flex-col gap-3 rounded-xl border border-wf-line bg-surface p-4 duration-200',
          className,
        )}
      >
        <h3 className='text-14 font-semibold text-wf-ink'>{title}</h3>
        <div className='flex flex-col gap-3'>
          <InsideFlatSection.Provider value={title}>
            {children}
          </InsideFlatSection.Provider>
        </div>
      </section>
    )
  // Open by default until the person first clicks it; from then on the section's own state decides.
  const open = isOpen || (openByDefault && !touched)
  const toggle = () => {
    if (openByDefault && !touched) {
      setTouched(true)
      if (!isOpen) return // shown open by default, the click closes it
    }
    onToggle()
  }
  if (bare)
    // The card wrapper inside is `gap-2.5 py-1`; in the Agents tabs every card sits 12px apart.
    return (
      <div className={cn('[&>div]:gap-3 [&>div]:py-0', className)}>
        {children}
      </div>
    )

  return (
    <div className={cn('flex flex-col gap-1', open && 'mb-2.5', className)}>
      <div
        className='group -mx-2 flex cursor-pointer items-center justify-between rounded-xl p-2 transition-all duration-300 select-none hover:bg-surface-hover active:scale-[0.99]'
        onClick={toggle}
      >
        <div className='flex items-center gap-2'>
          <span
            className={cn(
              'inline-block h-5 w-1 rounded transition-all duration-300',
              open ? 'scale-y-110 bg-primary-9' : 'bg-gray-3',
            )}
          />
          <Icon
            name={icon}
            className={cn(
              'animate-in zoom-in-50 h-4 w-4 transition-colors duration-300 duration-500',
              open ? 'text-primary-9' : 'text-gray-8',
            )}
          />
          <span
            className={cn(
              'text-13 font-medium transition-colors duration-300',
              open ? 'text-primary-9' : 'text-gray-11',
            )}
          >
            {title}
          </span>
        </div>
        <div
          className={cn(
            'transition-all duration-300',
            open ? 'text-primary-9' : 'text-gray-8',
          )}
        >
          <Icon
            name='lucide:chevron-down'
            className={cn(
              'h-4 w-4 transition-transform duration-300',
              open && 'rotate-180',
            )}
          />
        </div>
      </div>
      {open && (
        <div
          className={cn(
            'animate-in fade-in slide-in-from-top-2 rounded-xl duration-300',
            variant === 'premium'
              ? 'space-y-3 bg-surface-muted p-3'
              : 'space-y-3.5 border border-gray-2 bg-surface p-3.5 shadow-sm',
          )}
        >
          {children}
        </div>
      )}
    </div>
  )
}
