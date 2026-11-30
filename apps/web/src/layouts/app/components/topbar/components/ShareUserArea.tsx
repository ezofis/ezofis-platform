import { useLingui } from '@lingui/react/macro'
import IconButton from '@/components/base/button/IconButton'
import Icon from '@/components/base/icon/Icon'
import useShareGuest from '@/hooks/useShareGuest'
import { reloadToSignIn, resolveSignInPath } from '@/lib/branding/session'
import { clearClassicRuntimeCookie } from '@/lib/classic-gateway'
import authUserStore from '@/stores/authUserStore'

/** Shared-link sessions: the signed-in email and a Log out button, in place of the user menu. */
const ShareUserArea = () => {
  const { t } = useLingui()
  const email = authUserStore((state) => state.session?.email) || ''
  const resetAuthState = authUserStore((state) => state.resetAuthState)
  const { goToSignUp, isExternalGuest } = useShareGuest()

  const logout = () => {
    // An external guest has no account to sign in to: logging out leads to sign-up.
    if (isExternalGuest) {
      goToSignUp()
      return
    }
    const signInPath = resolveSignInPath()
    try {
      sessionStorage.clear()
    } catch {
      // ignore
    }
    clearClassicRuntimeCookie()
    // Hard redirect avoids SPA guard bounce and returns to the branded URL when used
    reloadToSignIn(signInPath)
    resetAuthState()
  }

  return (
    <div className='ml-3 flex items-center gap-1 border-l border-gray-4 pl-3'>
      {email ? (
        <span
          className='flex max-w-64 min-w-0 items-center gap-2 px-1 text-13 text-gray-11'
          title={email}
        >
          <Icon className='size-4 shrink-0 text-gray-10' name='tabler:mail' />
          <span className='truncate'>{email}</span>
        </span>
      ) : null}
      <IconButton
        ariaLabel={t`Log out`}
        className='text-gray-11 hover:bg-red-3 hover:text-red-11'
        color='gray'
        icon='tabler:power'
        size='md'
        tooltip={t`Log out`}
        variant='ghost'
        onClick={logout}
      />
    </div>
  )
}

ShareUserArea.displayName = 'ShareUserArea'
export default ShareUserArea
