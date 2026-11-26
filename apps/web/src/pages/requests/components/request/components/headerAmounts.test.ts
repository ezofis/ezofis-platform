import { describe, expect, it } from 'vitest'
import { isAmountStillLoading } from './headerAmounts'

describe('isAmountStillLoading', () => {
  it('keeps loading while the agent is running', () => {
    expect(
      isAmountStillLoading({ isProcessing: true, status: 'Non-Invoice' }),
    ).toBe(true)
    expect(
      isAmountStillLoading({ completedAtUtc: 'x', isProcessing: true }),
    ).toBe(true)
  })

  it('keeps loading while the status is a loading message or empty', () => {
    for (const status of [
      'Setting up...',
      'Finalizing Results...',
      'Preparing your request...',
      'Analyzing Invoice...',
      '',
      undefined,
    ])
      expect(isAmountStillLoading({ status })).toBe(true)
  })

  it('stops loading once the agent gave a result, even with no PO value (Not Matched)', () => {
    for (const status of [
      'Not Matched',
      'Matched',
      'Duplicate',
      'Non-Invoice',
      'Partially Matched',
      'Rejected',
    ])
      expect(isAmountStillLoading({ status })).toBe(false)
  })

  it('stops loading for a finished request', () => {
    expect(
      isAmountStillLoading({ completedAtUtc: '2026-11-26T11:36:45Z' }),
    ).toBe(false)
  })
})
