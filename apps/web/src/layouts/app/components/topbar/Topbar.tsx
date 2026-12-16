import { useLingui } from '@lingui/react/macro'
import { useLocation } from '@tanstack/react-router'
import Button from '@/components/base/button/Button'
import IconButton from '@/components/base/button/IconButton'
import useAskAIStore from '@/components/common/ask-ai/stores/useAskAIStore'
import TopbarModuleTabs from '@/components/common/templates/TopbarModuleTabs'
import SandboxTip from '@/features/sandbox/SandboxTip'
import { SandboxRight } from '@/features/sandbox/SandboxTopbar'
import SetupGuide from '@/features/setup-guide/SetupGuide'
import useIsGuestShare from '@/hooks/useIsGuestShare'
import useSettingsTopbarStore from '@/pages/settings/stores/useSettingsTopbarStore'
import TemplateDraftBar from '@/pages/staff/templates/TemplateDraftBar'
import usePlaygroundStore from '@/stores/usePlaygroundStore'
import cn from '@/utils/cn'
import SidebarToggle from '../sidebar/SidebarToggle'
import ExportActivity from './components/ExportActivity'
import GlobalSearch from './components/GlobalSearch'
import Notifications from './components/notifications/Notifications'
import PageTitle from './components/PageTitle'
import ShareSignUpButton from './components/ShareSignUpButton'
import ShareUserArea from './components/ShareUserArea'
import StorageMoveActivity from './components/StorageMoveActivity'
import TopbarMoreMenu from './components/TopbarMoreMenu'
import UserMenu from './components/user-menu/UserMenu'

const Topbar = () => {
  const { t } = useLingui()
  const { pathname } = useLocation()
  const openAskAI = useAskAIStore((state) => state.open)
  const isAskAIOpen = useAskAIStore((state) => state.isOpen)
  const isAskAIMaximized = useAskAIStore((state) => state.isMaximized)
  const isPlaygroundOpen = usePlaygroundStore((state) => state.isOpen)
  const openPlayground = usePlaygroundStore((state) => state.open)
  const closePlayground = usePlaygroundStore((state) => state.close)
  const topbarAction = useSettingsTopbarStore((state) => state.action)
  // Shared-link sessions show only the page title and the user menu.
  const isGuestShare = useIsGuestShare()

  const handleOpenAskAI = () => {
    // Read from store directly so HMR / stale closures can't block open.
    useAskAIStore.getState().open()
  }

  const isSearchPage = pathname.startsWith('/search')

  return (
    // z-30 normally. While the global search is open the topbar's stacking
    // context is lifted to z-50 so its dropdown clears page toolbars (e.g.
    // DynamicFilter, z-40) but stays below the sidebar (z-60), modals and
    // other overlays.
    <header
      className={cn(
        'sbx-topbar relative z-30 flex h-14 items-center justify-between border-b border-gray-3 bg-gradient-to-b from-gray-1 to-gray-2 px-4 has-[[data-global-search-open]]:z-50 max-md:gap-2 max-md:px-2',
      )}
    >
      <div className='flex items-center gap-2 max-lg:min-w-0 max-lg:flex-1'>
        {isGuestShare ? null : (
          <div className='flex items-center xl:hidden'>
            <SidebarToggle />
          </div>
        )}
        {!isAskAIMaximized && <PageTitle />}
        {!isAskAIMaximized && <TopbarModuleTabs />}
        <TemplateDraftBar />
      </div>

      <div className='flex items-center max-lg:shrink-0'>
        {isGuestShare ? null : (
          <>
            <SetupGuide />
            <SandboxRight />
            <StorageMoveActivity />
            <ExportActivity />
            {!isSearchPage && <GlobalSearch />}
            {/* Phone and tablet: these three move into the "More" menu. */}
            <div className='contents max-lg:hidden'>
              <IconButton
                ariaLabel={t`Ask AI`}
                color='gray'
                icon='lucide:bot'
                tooltip={t`Ask AI`}
                variant='ghost'
                className={
                  isAskAIOpen
                    ? 'text-primary-11 hover:text-primary-12'
                    : 'text-gray-11 hover:text-gray-13'
                }
                onClick={handleOpenAskAI}
              />
              <IconButton
                ariaLabel={t`Quick Help`}
                className='text-gray-11 hover:text-gray-13'
                color='gray'
                icon='lucide:help-circle'
                tooltip={t`Quick Help`}
                variant='ghost'
                onClick={() =>
                  globalThis.open(
                    'https://help.ezofis.com/',
                    '_blank',
                    'noopener',
                  )
                }
              />
              <IconButton
                ariaLabel={t`API Playground`}
                color='gray'
                icon='tabler:plug-connected'
                tooltip={t`API Playground`}
                variant='ghost'
                className={
                  isPlaygroundOpen
                    ? 'text-primary-11 hover:text-primary-12'
                    : 'text-gray-11 hover:text-gray-13'
                }
                onClick={() =>
                  isPlaygroundOpen ? closePlayground() : openPlayground()
                }
              />
            </div>
            <TopbarMoreMenu />
            <Notifications />
          </>
        )}
        {topbarAction && !isGuestShare ? (
          <Button
            className='ml-2'
            color={topbarAction.color ?? 'primary'}
            icon={topbarAction.icon}
            label={topbarAction.label}
            size='sm'
            variant='solid'
            onClick={topbarAction.onClick}
          />
        ) : null}
        {isGuestShare ? (
          // Shared-link sessions: the guest call to action, then the email and Log out.
          <>
            <ShareSignUpButton />
            <ShareUserArea />
          </>
        ) : (
          // The one-time sandbox tip points at the profile menu, so it sits in the same box.
          <div className='relative' data-topbar-avatar>
            <UserMenu />
            <SandboxTip />
          </div>
        )}
      </div>
    </header>
  )
}

Topbar.displayName = 'Topbar'
export default Topbar
