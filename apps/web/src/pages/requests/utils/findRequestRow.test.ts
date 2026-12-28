import { beforeEach, describe, expect, it, vi } from 'vitest'
import { findRequestRow } from './requestOverviewLoader'

const api = vi.hoisted(() => ({
  locateInstance: vi.fn(),
  getCompletedList: vi.fn(),
  getInboxList: vi.fn(),
  getProcess: vi.fn(),
  getSentList: vi.fn(),
}))

vi.mock('@/api/v6/workflows', () => ({
  default: api,
  workflowsApiV6: api,
}))
vi.mock('@/api/requests/requests', () => ({
  default: api,
  requestApi: api,
}))

describe('findRequestRow', () => {
  beforeEach(() => {
    const empty = { data: { items: [] }, error: '' }
    api.getInboxList.mockResolvedValue(empty)
    api.getSentList.mockResolvedValue(empty)
    api.getCompletedList.mockResolvedValue(empty)
    api.getProcess.mockRejectedValue(new Error('404'))
  })

  it('finds a finished request whose transaction id has moved on', async () => {
    const row = { mailbox: 'completed', workflowInstanceId: 'i1' }
    api.locateInstance.mockResolvedValue({ data: row, error: '' })

    await expect(
      findRequestRow('w1', 'i1', 'old-transaction'),
    ).resolves.toEqual(row)
  })
})
