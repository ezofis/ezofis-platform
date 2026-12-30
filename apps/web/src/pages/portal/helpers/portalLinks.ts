import type { ApiPortalLink, PortalIds } from '@/api/v6/portals'
import {
  getPortalShareUrl,
  keyInLink,
  linkNamesOwner,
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
      url: getPortalShareUrl(portal.number, ids, {
        key: keyInLink(portal.url),
        ownerInLink: linkNamesOwner(portal.url),
      }),
    }))
}
