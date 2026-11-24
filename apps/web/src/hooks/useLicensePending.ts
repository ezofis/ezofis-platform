import { useQuery } from '@tanstack/react-query'
import { getLicensePending } from '@/api/v6/licenseCenter'
import useStaffAccess from './useStaffAccess'

/**
 * EZOFIS staff only: how many license keys wait in License Center, Approvals (customer upgrade requests and keys
 * above the approval limits). 0 for everyone else. Refreshed every minute.
 */
const useLicensePending = () => {
  const { isStaff, sections } = useStaffAccess()
  const enabled = isStaff && sections.some((s) => s.id === 'license')
  const { data } = useQuery({
    enabled,
    queryFn: getLicensePending,
    queryKey: ['license-center', 'pending'],
    refetchInterval: 60_000,
    retry: false,
  })
  return enabled ? (data?.approvals ?? 0) : 0
}

export default useLicensePending
