import { describe, expect, it } from 'vitest'
import { getCompletionCard, isNonInvoiceDecision } from './completionCard'

describe('getCompletionCard', () => {
  it('shows the End step name, not Paid / Synced / SAP, for a Force Closed Non-Invoice', () => {
    expect(
      getCompletionCard({
        agentData: { decision: 'Non-Invoice' },
        stage: 'Force Closed',
        stageType: 'END',
      }),
    ).toEqual({
      badge: null,
      kind: 'completion',
      system: null,
      value: 'Force Closed',
    })
  })

  it('says Completed when the End step has no name', () => {
    expect(getCompletionCard({ agentData: {}, stageType: 'END' }).value).toBe(
      'Completed',
    )
    expect(getCompletionCard({ agentData: null }).value).toBe('Completed')
  })

  it('is a payment card only when the agent data says so', () => {
    expect(
      getCompletionCard({
        agentData: { erpSystem: 'SAP', paymentStatus: 'Paid' },
        stage: 'Paid',
        stageType: 'END',
      }),
    ).toEqual({
      badge: 'Synced',
      kind: 'payment',
      system: 'SAP',
      value: 'Paid',
    })
    expect(
      getCompletionCard({
        agentData: {
          paymentSyncStatus: 'Pending',
          poMasterSourceType: 'quickbooks',
        },
        stage: 'Posted',
        stageType: 'END',
      }),
    ).toEqual({
      badge: 'Pending',
      kind: 'payment',
      system: 'QuickBooks',
      value: 'Posted',
    })
  })

  it('does not name an ERP when the data has none', () => {
    expect(
      getCompletionCard({ agentData: { payment_status: 'Paid' } }).system,
    ).toBeNull()
  })
})

describe('isNonInvoiceDecision', () => {
  it('recognises the Non-Invoice decision however it is written', () => {
    for (const d of [
      'Non-Invoice',
      'NON-INVOICE',
      'non invoice',
      'Non_Invoice',
      ' Non-Invoice ',
    ])
      expect(isNonInvoiceDecision(d)).toBe(true)
  })

  it('is false for every other decision', () => {
    for (const d of [
      'Matched',
      'Duplicate',
      'Not Matched',
      '',
      null,
      undefined,
    ])
      expect(isNonInvoiceDecision(d)).toBe(false)
  })
})
