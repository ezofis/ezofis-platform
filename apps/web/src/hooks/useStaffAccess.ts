import { useQuery } from '@tanstack/react-query'
import { getStaffMe } from '@/api/v6/staff'
import authUserStore from '@/stores/authUserStore'

/**
 * Whether the signed-in person is EZOFIS platform staff, and which staff sections exist.
 * The API decides (a customer's admin gets 403), so this never guesses from a role name.
 * Any failure means "not staff": the staff area simply does not appear.
 */
const useStaffAccess = () => {
  const isAuthenticated = authUserStore((state) => state.isAuthenticated)
  const { data, isLoading } = useQuery({
    enabled: Boolean(isAuthenticated),
    queryFn: getStaffMe,
    queryKey: ['staff-me'],
    retry: false,
    staleTime: 10 * 60 * 1000,
  })
  return {
    isLoading,
    isStaff: Boolean(data?.isStaff),
    sections: data?.sections ?? [],
  }
}

export default useStaffAccess
