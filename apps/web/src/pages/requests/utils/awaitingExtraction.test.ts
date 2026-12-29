import { describe, expect, it } from 'vitest'
import { EXTRACTION_WAIT_MS, isAwaitingExtraction } from './awaitingExtraction'

const createdAt = '2026-12-29T10:00:00Z'
const base = {
  createdAt,
  hasDecision: true,
  hasValues: false,
  now: Date.parse(createdAt) + 30_000,
}

describe('isAwaitingExtraction', () => {
  it('waits when a new request has a verdict but no values', () => {
    expect(isAwaitingExtraction(base)).toBe(true)
    // The same time written without a zone is still UTC.
    expect(
      isAwaitingExtraction({ ...base, createdAt: '2026-12-29T10:00:00' }),
    ).toBe(true)
  })

  it('stops once the values are in, or there is no verdict', () => {
    expect(isAwaitingExtraction({ ...base, hasValues: true })).toBe(false)
    expect(isAwaitingExtraction({ ...base, hasDecision: false })).toBe(false)
  })

  it('never waits on an old or undated request', () => {
    const later = Date.parse(createdAt) + EXTRACTION_WAIT_MS
    expect(isAwaitingExtraction({ ...base, now: later })).toBe(false)
    expect(isAwaitingExtraction({ ...base, createdAt: undefined })).toBe(false)
  })
})
