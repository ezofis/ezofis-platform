import ExploreAgentsButton from '@/components/common/ExploreAgentsButton'
import useShareGuest from '@/hooks/useShareGuest'

/**
 * Shared-link pages only: invites a share guest (someone with no organization of their own) to create an
 * account. A colleague from the same tenant who opened the link never sees it.
 */
const ShareSignUpButton = () => {
  const { goToSignUp, isExternalGuest } = useShareGuest()

  if (!isExternalGuest) return null

  return <ExploreAgentsButton className='ml-2' onClick={goToSignUp} />
}

ShareSignUpButton.displayName = 'ShareSignUpButton'
export default ShareSignUpButton
