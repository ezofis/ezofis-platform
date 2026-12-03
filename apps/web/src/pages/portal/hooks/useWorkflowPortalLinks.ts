import { useQuery } from '@tanstack/react-query'
import { listPortalConfigs } from '@/pages/settings/helpers/portalConfigStorage'
import authUserStore from '@/stores/authUserStore'
import { portalLinksForWorkflow } from '../helpers/portalLinks'

// Portal links for a workflow. Portal settings are saved per user, so these are
// the signed-in user's own portals.
export const useWorkflowPortalLinks = (
  workflowId: number | string | undefined,
  enabled: boolean,
) => {
  const tenantId = authUserStore((state) => state.session?.tenantId || '')
  const userId = authUserStore((state) => state.session?.id || '')

  const { data } = useQuery({
    enabled: enabled && Boolean(workflowId && tenantId && userId),
    queryKey: ['portal-configs', tenantId, userId],
    queryFn: async () => {
      const result = await listPortalConfigs({ tenantId, userId })
      if (result.error) throw new Error(result.error)
      return result.data
    },
  })

  return portalLinksForWorkflow(data || [], workflowId, { tenantId, userId })
}
