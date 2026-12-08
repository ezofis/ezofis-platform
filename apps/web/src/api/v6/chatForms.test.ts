import { describe, expect, it, vi } from 'vitest'
import { axiosV6 } from '@/api/axios'
import { chatFormsApi } from './chatForms'

vi.mock('@/api/axios', () => ({
  axiosV6: { post: vi.fn(async () => ({ data: { chat: {} } })) },
}))

describe('chatFormsApi', () => {
  // The base URL ends in /api, so a path starting with it would call /api/api.
  it('calls the API without repeating /api', async () => {
    await chatFormsApi.start('w1', { message: 'hi' })
    expect(axiosV6.post).toHaveBeenCalledWith('/chat-forms/w1/conversations', {
      message: 'hi',
    })
  })
})
