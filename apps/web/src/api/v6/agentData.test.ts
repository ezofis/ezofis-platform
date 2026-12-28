import { beforeEach, describe, expect, it, vi } from 'vitest'

const get = vi.fn()
vi.mock('../axios', () => ({
  axiosV6: { get: (...a: unknown[]) => get(...a) },
}))

const { agentDataApi } = await import('./agentData')

describe('agentDataApi.overview', () => {
  beforeEach(() => get.mockReset())

  it('is never cancelled by an identical request from another box on the same tab', async () => {
    get.mockResolvedValue({
      data: { documents: [], rule_sets: [], tables: [] },
    })
    await agentDataApi.overview('ap-invoice')
    expect(get).toHaveBeenCalledWith(
      expect.stringContaining('/agents/ap-invoice/data/overview'),
      { skipCancellation: true },
    )
  })
})
