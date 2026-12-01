import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { openApSetupPreview } from '@/pages/dashboard/workflows/setupPreview'
import authUserStore from '@/stores/authUserStore'
import { hasApSetupWorkflow } from '../utils/apSetupStatus'

export const AP_SETUP_DONE_QUERY_KEY = 'apSetupDone'

/**
 * The guided Accounts Payable setup, offered from the Setup guide, the workflow list and New Workflow until it has
 * been run in this workspace. `available` is false while checking, so no entry point flashes and then disappears.
 */
const useApSetupOffer = (enabled = true) => {
  const navigate = useNavigate()
  const tenantId = authUserStore((state) => state.session?.tenantId)
  const { data: done } = useQuery({
    enabled: enabled && Boolean(tenantId),
    queryFn: hasApSetupWorkflow,
    queryKey: [AP_SETUP_DONE_QUERY_KEY, tenantId],
  })

  const start = () => {
    // The AP setup runs on the dashboard, as it does after onboarding.
    openApSetupPreview()
    void navigate({ to: '/' })
  }

  return { available: done === false, start }
}

export default useApSetupOffer
