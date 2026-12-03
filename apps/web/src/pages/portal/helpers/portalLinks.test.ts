import { describe, expect, it } from 'vitest'
import {
  emptyPortalConfig,
  type PortalConfig,
} from '@/pages/settings/helpers/portalConfigStorage'
import { portalLinksForWorkflow } from './portalLinks'

const portal = (
  id: number,
  workflowIds: Array<number | string>,
  extra: Partial<PortalConfig> = {},
): PortalConfig => ({
  ...emptyPortalConfig(),
  id,
  name: `Portal ${id}`,
  workflows: workflowIds.map((workflowId) => ({
    category: [],
    categoryFieldId: '',
    categoryFieldMasterSync: [],
    id: workflowId,
    name: '',
    processInfo: [],
  })),
  ...extra,
})

const ids = { tenantId: 'tenant-1', userId: 'owner-1' }

describe('portalLinksForWorkflow', () => {
  it('returns only the portals connected to the workflow', () => {
    const links = portalLinksForWorkflow(
      [portal(1, [10]), portal(2, [20]), portal(3, [20, '10'])],
      '10',
      ids,
    )

    expect(links.map((link) => link.name)).toEqual(['Portal 1', 'Portal 3'])
    expect(links[0].url).toContain(
      '/portals/1?tenantId=tenant-1&userId=owner-1',
    )
  })

  it('falls back to the single saved workflow id', () => {
    const links = portalLinksForWorkflow(
      [portal(4, [], { workflowId: 10 })],
      10,
      ids,
    )

    expect(links).toHaveLength(1)
  })

  it('returns nothing without a workflow id', () => {
    expect(portalLinksForWorkflow([portal(5, [])], undefined, ids)).toEqual([])
  })
})
