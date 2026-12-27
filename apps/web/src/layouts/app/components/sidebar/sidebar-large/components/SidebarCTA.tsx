import { useLingui } from '@lingui/react/macro'
import Icon from '@/components/base/icon/Icon'
import useRequestDemoStore from '@/layouts/app/stores/useRequestDemoStore'
import useSidebarStore from '@/layouts/app/stores/useSidebarStore'
import cn from '@/utils/cn'

/** `className` adjusts the outer card (e.g. no margins when shown in the collapsed sidebar's hover card). */
const SidebarCTA = ({ className }: { className?: string }) => {
  const { t } = useLingui()
  const isDemoFormOpen = useRequestDemoStore((s) => s.isDemoFormOpen)
  const openDemoForm = useRequestDemoStore((s) => s.openDemoForm)
  const closeSidebar = useSidebarStore((s) => s.closeSidebar)

  const handleRequestDemo = () => {
    openDemoForm()
    closeSidebar()
  }

  return (
    <div
      className={cn(
        // Short screens: the menu needs the room, or Settings ends up out of sight.
        'mx-3 mb-3 rounded-xl bg-gradient-to-br from-primary-9 to-primary-11 p-4 shadow-md transition-all duration-300 hover:shadow-lg [@media(max-height:640px)]:hidden',
        isDemoFormOpen &&
          'ring-2 ring-yellow-3 ring-offset-2 ring-offset-white',
        className,
      )}
    >
      {/* Header */}
      <div className='mb-2 flex items-center gap-2'>
        <Icon
          className='size-4 shrink-0 text-yellow-3'
          name='lucide:workflow'
        />
        <span className='text-[12px] font-bold tracking-wider text-white uppercase'>
          AP Automation
        </span>
      </div>

      {/* Description */}
      <p className='mb-4 text-xs leading-relaxed text-primary-2 opacity-95'>
        {t`Streamline your Accounts Payable with intelligent PO matching, automated invoice routing, and seamless integrations.`}
      </p>

      {/* CTA Button */}
      <button
        aria-current={isDemoFormOpen ? 'page' : undefined}
        type='button'
        className={cn(
          'flex w-full items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold shadow-sm transition-all duration-200 active:scale-95',
          isDemoFormOpen
            ? 'bg-primary-1 text-primary-11 ring-2 ring-primary-8'
            : 'bg-surface text-primary-11 hover:bg-primary-1',
        )}
        onClick={handleRequestDemo}
      >
        <Icon className='size-3.5' name='lucide:calendar-check' />
        {t`Request a Demo`}
      </button>
    </div>
  )
}

SidebarCTA.displayName = 'SidebarCTA'
export default SidebarCTA
