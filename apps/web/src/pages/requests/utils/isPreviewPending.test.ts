import { describe, expect, it } from 'vitest'
import { isPreviewPending } from './isPreviewPending'

const settled = {
  attachmentCount: 0,
  attachmentsFetched: true,
  fileLoading: false,
  fileMissing: false,
  requestLoading: false,
}

describe('isPreviewPending', () => {
  it('is pending while anything the preview needs is still coming', () => {
    expect(isPreviewPending({ ...settled, requestLoading: true })).toBe(true)
    expect(isPreviewPending({ ...settled, attachmentsFetched: false })).toBe(
      true,
    )
    expect(isPreviewPending({ ...settled, attachmentCount: 1 })).toBe(true)
    expect(isPreviewPending({ ...settled, fileLoading: true })).toBe(true)
  })

  it('is not pending once there is nothing to show', () => {
    expect(isPreviewPending(settled)).toBe(false)
    expect(
      isPreviewPending({ ...settled, attachmentCount: 1, fileMissing: true }),
    ).toBe(false)
  })
})
