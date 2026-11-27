import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveSharedRequestDeepLink } from './sharedRequestDeepLink'

const { axiosV6 } = vi.hoisted(() => ({ axiosV6: vi.fn() }))

vi.mock('@/api/axios', () => ({ axiosV6 }))

const share = {
  sourceItemId: 'item-1',
  sourceRepositoryId: 'repo-1',
  workflowInstanceId: 'AAAA-1111',
}

describe('resolveSharedRequestDeepLink', () => {
  beforeEach(() => {
    axiosV6.mockReset()
  })

  it('returns the workflow of the shared request', async () => {
    axiosV6.mockResolvedValue({
      data: {
        hasTicket: true,
        ticket: { workflowId: 'wf-1', workflowInstanceId: 'aaaa-1111' },
        tickets: [
          { workflowId: 'wf-2', workflowInstanceId: 'other' },
          { workflowId: 'wf-1', workflowInstanceId: 'aaaa-1111' },
        ],
      },
    })

    await expect(resolveSharedRequestDeepLink(share)).resolves.toEqual({
      processId: 'AAAA-1111',
      workflowId: 'wf-1',
    })
    expect(axiosV6).toHaveBeenCalledWith({
      method: 'GET',
      url: '/repositories/repo-1/items/item-1/ticket',
    })
  })

  it('returns null when the share is not a request share', async () => {
    await expect(
      resolveSharedRequestDeepLink({ ...share, workflowInstanceId: undefined }),
    ).resolves.toBeNull()
    expect(axiosV6).not.toHaveBeenCalled()
  })

  it('returns null when the file has no matching ticket', async () => {
    axiosV6.mockResolvedValue({
      data: {
        hasTicket: true,
        tickets: [{ workflowId: 'wf-2', workflowInstanceId: 'other' }],
      },
    })
    await expect(resolveSharedRequestDeepLink(share)).resolves.toBeNull()

    axiosV6.mockResolvedValue({ data: { hasTicket: false } })
    await expect(resolveSharedRequestDeepLink(share)).resolves.toBeNull()
  })

  it('returns null when the lookup fails', async () => {
    axiosV6.mockImplementation(async () => {
      throw new Error('network')
    })
    await expect(resolveSharedRequestDeepLink(share)).resolves.toBeNull()
  })
})
