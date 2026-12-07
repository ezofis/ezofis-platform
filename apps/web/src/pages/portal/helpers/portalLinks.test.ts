import { describe, expect, it } from 'vitest'
import { portalLinksForWorkflow } from './portalLinks'

const portal = (number: number, workflowIds: string[]) => ({
  name: `Portal ${number}`,
  number,
  workflow_ids: workflowIds,
})

const ids = { tenantId: 'tenant-1', userId: 'owner-1' }

describe('portalLinksForWorkflow', () => {
  it('returns only the portals connected to the workflow', () => {
    const links = portalLinksForWorkflow(
      [portal(1, ['10']), portal(2, ['20']), portal(3, ['20', '10'])],
      10,
      ids,
    )

    expect(links.map((link) => link.name)).toEqual(['Portal 1', 'Portal 3'])
    expect(links[0].url).toContain(
      '/portals/1?tenantId=tenant-1&userId=owner-1',
    )
  })

  it('returns nothing without a workflow id', () => {
    expect(portalLinksForWorkflow([portal(5, ['10'])], undefined, ids)).toEqual(
      [],
    )
  })
})
