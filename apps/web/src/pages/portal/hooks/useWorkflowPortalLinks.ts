import { useQuery } from '@tanstack/react-query'
import { listMyPortalLinks } from '@/api/v6/portals'
import authUserStore from '@/stores/authUserStore'
import { portalLinksForWorkflow } from '../helpers/portalLinks'

// Portal links for a workflow: the signed-in user's own published portals.
export const useWorkflowPortalLinks = (
  workflowId: number | string | undefined,
  enabled: boolean,
) => {
  const tenantId = authUserStore((state) => state.session?.tenantId || '')
  const userId = authUserStore((state) => state.session?.id || '')

  const { data } = useQuery({
    enabled: enabled && Boolean(workflowId && tenantId && userId),
    queryKey: ['portal-links', tenantId, userId],
    queryFn: async () => {
      const result = await listMyPortalLinks()
      if (result.error) throw new Error(result.error)
      return result.data?.portals || []
    },
  })

  return portalLinksForWorkflow(data || [], workflowId, { tenantId, userId })
}
