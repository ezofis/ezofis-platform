import { useQuery } from '@tanstack/react-query'
import { useCallback } from 'react'
import { getShareGuestStatus } from '@/api/v6/me'
import useIsGuestShare from '@/hooks/useIsGuestShare'
import { reloadToSignIn } from '@/lib/branding/session'
import { clearClassicRuntimeCookie } from '@/lib/classic-gateway'
import authUserStore from '@/stores/authUserStore'

/**
 * Shared-link sessions: whether the signed-in user is an external guest (no organization of their own), and the
 * action that takes them to sign-up. A colleague from the same tenant who opened the link is not external.
 */
const useShareGuest = () => {
  const isGuestShare = useIsGuestShare()
  const email = authUserStore((state) => state.session?.email)
  const resetAuthState = authUserStore((state) => state.resetAuthState)

  const { data } = useQuery({
    enabled: isGuestShare && Boolean(email),
    queryFn: getShareGuestStatus,
    queryKey: ['me', 'share-guest', email],
    retry: false,
    staleTime: 5 * 60 * 1000,
  })

  // Sign-up is only reachable signed out, so the guest session ends first (same as Log out).
  const goToSignUp = useCallback(() => {
    try {
      sessionStorage.clear()
    } catch {
      // ignore
    }
    clearClassicRuntimeCookie()
    reloadToSignIn('/sign-up')
    resetAuthState()
  }, [resetAuthState])

  return {
    goToSignUp,
    isExternalGuest: isGuestShare && Boolean(data?.isExternal),
  }
}

export default useShareGuest
