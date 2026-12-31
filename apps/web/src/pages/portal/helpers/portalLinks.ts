import type { ApiPortalLink } from '@/api/v6/portals'
import {
  getPortalPublicUrl,
  keyInLink,
} from '@/pages/settings/helpers/portalConfigStorage'

export type PortalShareLink = { id: string; name: string; url: string }

// The public links of the portals this workflow is connected to
export const portalLinksForWorkflow = (
  portals: ApiPortalLink[],
  workflowId: number | string | undefined,
): PortalShareLink[] => {
  const target = String(workflowId ?? '')
  if (!target) return []

  return portals
    .filter((portal) => portal.workflow_ids.some((id) => String(id) === target))
    .flatMap((portal) => {
      const key = keyInLink(portal.url)
      if (!key) return []
      return {
        id: String(portal.number),
        name: portal.name || String(portal.number),
        url: getPortalPublicUrl(key),
      }
    })
}
