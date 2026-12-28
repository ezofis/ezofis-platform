import type { Menus } from '@/layouts/app/types'
import IconButton from '@/components/base/button/IconButton'
import Drawer from '@/components/base/Drawer'
import ScrollArea from '@/components/base/scroll-area/ScrollArea'
import Logo from '@/components/common/Logo'
import useSidebarStore from '@/layouts/app/stores/useSidebarStore'
import MenuItem from './components/MenuItem'
import SidebarCTA from './components/SidebarCTA'

interface Props {
  menus: Menus
}

const SidebarLarge = ({ menus }: Props) => {
  const isSidebarOpen = useSidebarStore((state) => state.isSidebarOpen)
  const closeSidebar = useSidebarStore((state) => state.closeSidebar)

  return (
    <Drawer
      offset={0}
      opened={isSidebarOpen}
      position='left'
      width={260}
      onClose={closeSidebar}
    >
      <div className='flex h-svh flex-col justify-between pb-4'>
        <div className='flex min-h-0 flex-1 flex-col'>
          <div className='mb-3 flex h-16 shrink-0 items-center justify-between gap-2 px-3'>
            <Logo hideMark />
            <IconButton
              color='gray'
              icon='material-symbols:side-navigation'
              variant='ghost'
              onClick={closeSidebar}
            />
          </div>

          {/* Takes whatever the logo and the card below leave, so the menu keeps the room when the card is hidden. */}
          <div className='min-h-0 flex-1'>
            <ScrollArea height='100%'>
              <div className='flex h-full flex-col'>
                <nav className='space-y-4 px-3'>
                  {menus.map((group) => (
                    <div key={group.label}>
                      <div className='flex h-6 items-center px-2 py-0 text-xs text-gray-10'>
                        {group.label}
                      </div>
                      <ul className='m-0 list-none space-y-1 p-0'>
                        {group.items.map((item) => (
                          <MenuItem
                            key={item.label}
                            {...item}
                            onClick={closeSidebar}
                          />
                        ))}
                      </ul>
                    </div>
                  ))}
                </nav>
              </div>
            </ScrollArea>
          </div>
        </div>

        {/* Pinned CTA */}
        <SidebarCTA />
      </div>
    </Drawer>
  )
}

SidebarLarge.displayName = 'SidebarLarge'
export default SidebarLarge
