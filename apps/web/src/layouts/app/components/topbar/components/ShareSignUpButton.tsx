import { useLingui } from '@lingui/react/macro'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'
import useShareGuest from '@/hooks/useShareGuest'

/**
 * Shared-link pages only: invites a share guest (someone with no organization of their own) to create an
 * account. A colleague from the same tenant who opened the link never sees it.
 */
const ShareSignUpButton = () => {
  const { t } = useLingui()
  const { goToSignUp, isExternalGuest } = useShareGuest()

  if (!isExternalGuest) return null

  return (
    <Button
      className='share-signup-cta ml-2 h-9 gap-2 rounded-lg px-3.5 text-14 font-semibold'
      color='primary'
      size='lg'
      variant='solid'
      onClick={goToSignUp}
    >
      <Icon className='size-4' name='tabler:sparkles' variant='outline-white' />
      <span>{t`Explore EZOFIS & start your trial`}</span>
    </Button>
  )
}

ShareSignUpButton.displayName = 'ShareSignUpButton'
export default ShareSignUpButton
