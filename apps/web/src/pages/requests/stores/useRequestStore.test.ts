import { describe, expect, it } from 'vitest'
import { withoutLocalFile } from './useRequestStore'

describe('withoutLocalFile', () => {
  it('drops temporary file addresses before the request is stored', () => {
    const item = { _localFileUrl: 'blob:http://x/1', itemId: 'a' }
    expect(withoutLocalFile(item)).toEqual({ itemId: 'a' })
    expect(item._localFileUrl).toBe('blob:http://x/1')
  })

  it('keeps server addresses and empty values', () => {
    const item = { localUrl: 'https://example.com/a.pdf' }
    expect(withoutLocalFile(item)).toEqual(item)
    expect(withoutLocalFile(null)).toBeNull()
  })
})
