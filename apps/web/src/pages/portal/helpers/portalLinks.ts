import type { ApiPortalLink, PortalIds } from '@/api/v6/portals'
import {
  getPortalPublicUrl,
  linkNamesOwner,
  publicLinkIds,
} from '@/pages/settings/helpers/portalConfigStorage'

export type PortalShareLink = { id: string; name: string; url: string }

// The public links of the portals this workflow is connected to
export const portalLinksForWorkflow = (
  portals: ApiPortalLink[],
  workflowId: number | string | undefined,
  ids: PortalIds,
): PortalShareLink[] => {
  const target = String(workflowId ?? '')
  if (!target) return []

  return portals
    .filter((portal) => portal.workflow_ids.some((id) => String(id) === target))
    .map((portal) => ({
      id: String(portal.number),
      name: portal.name || String(portal.number),
      url: getPortalPublicUrl(
        portal.number,
        publicLinkIds(ids, linkNamesOwner(portal.url)),
      ),
    }))
}
