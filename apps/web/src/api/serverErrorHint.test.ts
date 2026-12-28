import { describe, expect, it, vi } from 'vitest'
import { addServerErrorHint } from './serverErrorHint'

describe('addServerErrorHint', () => {
  it('adds the reference to the message and logs the call', () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const data = { correlationId: 'abc:1', error: 'Something went wrong' }

    addServerErrorHint({
      config: { method: 'put', url: '/index/9?q=secret' },
      response: { data, status: 500 },
    })

    expect(data.error).toBe('Something went wrong (ref abc:1)')
    expect(log).toHaveBeenCalledWith(
      '[server error]',
      'PUT',
      '/index/9',
      500,
      '',
      'abc:1',
    )
    log.mockRestore()
  })

  it('leaves ordinary refusals alone', () => {
    const data = { correlationId: 'abc:1', error: 'Name is taken' }

    addServerErrorHint({ response: { data, status: 400 } })

    expect(data.error).toBe('Name is taken')
  })
})
