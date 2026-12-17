import { useLingui } from '@lingui/react/macro'
import IconButton from '@/components/base/button/IconButton'
import Menu from '@/components/base/menu/Menu'
import MenuItem from '@/components/base/menu/MenuItem'
import useAskAIStore from '@/components/common/ask-ai/stores/useAskAIStore'
import useMcpTopbarStore from '@/stores/useMcpTopbarStore'

/** Phone and tablet: Ask AI, Quick Help and API Playground, which do not fit in the top bar. */
const TopbarMoreMenu = () => {
  const { t } = useLingui()

  return (
    <div className='lg:hidden'>
      <Menu
        position='bottom-end'
        width={200}
        target={
          <IconButton
            ariaLabel={t`More`}
            color='gray'
            icon='tabler:dots-vertical'
            variant='ghost'
          />
        }
      >
        <MenuItem
          icon='lucide:bot'
          label={t`Ask AI`}
          onClick={() => useAskAIStore.getState().open()}
        />
        <MenuItem
          icon='lucide:help-circle'
          label={t`Quick Help`}
          onClick={() =>
            globalThis.open('https://help.ezofis.com/', '_blank', 'noopener')
          }
        />
        <MenuItem
          icon='tabler:plug-connected'
          label={t`API Playground`}
          onClick={() => useMcpTopbarStore.getState().open('connect')}
        />
      </Menu>
    </div>
  )
}

TopbarMoreMenu.displayName = 'TopbarMoreMenu'
export default TopbarMoreMenu
