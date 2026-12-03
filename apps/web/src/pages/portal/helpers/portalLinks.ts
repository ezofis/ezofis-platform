import type { PortalJsonIds } from '@/api/v6/portalJson'
import {
  getPortalPublicUrl,
  type PortalConfig,
} from '@/pages/settings/helpers/portalConfigStorage'

export type PortalShareLink = { id: string; name: string; url: string }

// The public links of the portals this workflow is connected to
export const portalLinksForWorkflow = (
  portals: PortalConfig[],
  workflowId: number | string | undefined,
  ids: PortalJsonIds,
): PortalShareLink[] => {
  const target = String(workflowId ?? '')
  if (!target) return []

  return portals
    .filter((portal) => {
      const connected = portal.workflows.length
        ? portal.workflows.map((workflow) => workflow.id)
        : [portal.workflowId]
      return connected.some((id) => String(id) === target)
    })
    .map((portal) => ({
      id: String(portal.id),
      name: portal.name || String(portal.id),
      url: getPortalPublicUrl(portal.id, ids),
    }))
}
