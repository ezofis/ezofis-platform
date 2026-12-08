import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createAgent } from './agentLifecycle'

const http = vi.hoisted(() => vi.fn())
vi.mock('@/api/axios', () => ({ axiosV6: http }))
vi.mock('../axios', () => ({ axiosV6: http }))

beforeEach(() => {
  http.mockReset()
  http.mockResolvedValue({ data: { agent: { slug: 'a' } } })
})

describe('createAgent', () => {
  it.each([
    ['form', ['text']],
    ['documents', ['documents']],
    ['both', ['text', 'documents']],
  ] as const)('sends "%s" as the list the API takes', async (choice, list) => {
    await createAgent({ accepts: choice, name: 'A', purpose: '' })
    expect(http.mock.calls[0][0].data.accepts).toEqual(list)
  })
})
