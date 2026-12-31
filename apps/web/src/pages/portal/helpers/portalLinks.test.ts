import { describe, expect, it } from 'vitest'
import { portalLinksForWorkflow } from './portalLinks'

const key = (number: number) =>
  `11111111-2222-3333-4444-${String(number).padStart(12, '0')}`

const portal = (number: number, workflowIds: string[]) => ({
  name: `Portal ${number}`,
  number,
  url: `https://x.example.com/portals/${key(number)}`,
  workflow_ids: workflowIds,
})

describe('portalLinksForWorkflow', () => {
  it('returns only the portals connected to the workflow', () => {
    const links = portalLinksForWorkflow(
      [portal(1, ['10']), portal(2, ['20']), portal(3, ['20', '10'])],
      10,
    )

    expect(links.map((link) => link.name)).toEqual(['Portal 1', 'Portal 3'])
  })

  it('gives the key link, without the tenant or the number', () => {
    const [link] = portalLinksForWorkflow([portal(1, ['10'])], 10)

    expect(link.url.endsWith(`/portals/${key(1)}`)).toBe(true)
  })

  it('returns nothing without a workflow id', () => {
    expect(portalLinksForWorkflow([portal(5, ['10'])], undefined)).toEqual([])
  })
})
