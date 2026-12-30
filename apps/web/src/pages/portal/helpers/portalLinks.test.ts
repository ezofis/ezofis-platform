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
    expect(links[0].url).toMatch(/\/portals\/1\?tenantId=tenant-1$/)
  })

  it('names the owner only when the API link does', () => {
    const shared = {
      ...portal(1, ['10']),
      url: 'https://x.example.com/portals/1?tenantId=tenant-1&userId=owner-1',
    }

    expect(portalLinksForWorkflow([shared], 10, ids)[0].url).toContain(
      '/portals/1?tenantId=tenant-1&userId=owner-1',
    )
  })

  it('gives a secure portal its key link, without the tenant', () => {
    const portalId = '11111111-2222-3333-4444-555555555555'
    const secure = {
      ...portal(1, ['10']),
      url: `https://x.example.com/portals/${portalId}`,
    }

    const [link] = portalLinksForWorkflow([secure], 10, ids)

    expect(link.url.endsWith(`/portals/${portalId}`)).toBe(true)
  })

  it('returns nothing without a workflow id', () => {
    expect(portalLinksForWorkflow([portal(5, ['10'])], undefined, ids)).toEqual(
      [],
    )
  })
})
