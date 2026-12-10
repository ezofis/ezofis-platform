import { afterEach, describe, expect, it, vi } from 'vitest'
import { waitForRerun } from './rerunWait'

const api = vi.hoisted(() => ({ getInstanceAgentRuns: vi.fn() }))
vi.mock('@/api/v6/agentRuns', () => api)

const saved = (createdAt: string, status = 'succeeded') => ({
  activityId: 'a1',
  attempt: 2,
  createdAt,
  run: { error: null, outcome: 'QUALIFY', status },
})
const before = saved('2026-01-01T00:00:00Z')

afterEach(() => vi.clearAllMocks())

describe('waitForRerun', () => {
  it('waits past the earlier run and a failed poll for the new one', async () => {
    api.getInstanceAgentRuns
      .mockResolvedValueOnce([before])
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([saved('2026-01-01T00:10:00Z')])
    const out = await waitForRerun('w', 'i', 'a1', before as never, 1, 5000)
    expect(out).toMatchObject({ outcome: 'QUALIFY', status: 'succeeded' })
    expect(api.getInstanceAgentRuns).toHaveBeenCalledTimes(3)
  })

  it('gives up when nothing new is saved', async () => {
    api.getInstanceAgentRuns.mockResolvedValue([before])
    expect(
      await waitForRerun('w', 'i', 'a1', before as never, 1, 20),
    ).toBeNull()
  })
})
