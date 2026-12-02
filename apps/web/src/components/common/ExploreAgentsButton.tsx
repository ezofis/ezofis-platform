import { useLingui } from '@lingui/react/macro'
import Icon from '@/components/base/icon/Icon'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import cn from '@/utils/cn'

interface Props {
  className?: string
  onClick: () => void
}

/**
 * Shared-link pages, new guests only: "Explore EZOFIS AI Agents" call to action. Gradient (purple → blue → cyan)
 * with a slow drifting colour and shine; see `.share-signup-cta` in styles/index.css.
 */
const ExploreAgentsButton = ({ className, onClick }: Props) => {
  const { t } = useLingui()

  return (
    <button
      type='button'
      className={cn(
        'share-signup-cta group flex h-9 shrink-0 items-center gap-2 rounded-xl px-4 text-14 font-semibold active:scale-[0.98]',
        className,
      )}
      onClick={onClick}
    >
      <AiBrandIcon className='relative z-[1] size-4' variant='white' />
      <span className='relative z-[1]'>{t`Explore EZOFIS AI Agents`}</span>
      <Icon
        className='relative z-[1] size-4 transition-transform duration-300 group-hover:translate-x-0.5'
        name='tabler:arrow-right'
        variant='outline-white'
      />
    </button>
  )
}

ExploreAgentsButton.displayName = 'ExploreAgentsButton'
export default ExploreAgentsButton
