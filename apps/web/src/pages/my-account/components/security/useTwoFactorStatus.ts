import { useQuery } from '@tanstack/react-query'
import { getTwoFactorStatus } from '@/api/v6/twoFactor'
import authUserStore from '@/stores/authUserStore'

export const twoFactorStatusKey = (userId: string | undefined) => [
  'two-factor-status',
  userId,
]

/** Two-factor sign in status of the signed-in user, used by the Security step. */
const useTwoFactorStatus = () => {
  const userId = authUserStore((state) => state.session?.id)
  return useQuery({
    enabled: Boolean(userId),
    queryKey: twoFactorStatusKey(userId),
    queryFn: () => getTwoFactorStatus(userId as string),
  })
}

export default useTwoFactorStatus
