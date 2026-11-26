import { describe, expect, it } from 'vitest'
import {
  getCompletionCard,
  getDuplicatePoMatch,
  getPoMatchingTone,
  isNonInvoiceDecision,
} from './completionCard'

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

describe('getPoMatchingTone', () => {
  it('follows the decision, so Not Matched is red even with a PO number', () => {
    expect(getPoMatchingTone('Matched', true)).toBe('success')
    expect(getPoMatchingTone('Approved', true)).toBe('success')
    expect(getPoMatchingTone('Partially Matched', true)).toBe('warning')
    expect(getPoMatchingTone('PARTIALLY_APPROVED', true)).toBe('warning')
    expect(getPoMatchingTone('Not Matched', true)).toBe('danger')
    expect(getPoMatchingTone('No Match', false)).toBe('danger')
    expect(getPoMatchingTone('Rejected', true)).toBe('danger')
  })

  it('keeps the old rule when the decision is unknown', () => {
    expect(getPoMatchingTone('', true)).toBe('success')
    expect(getPoMatchingTone(undefined, false)).toBe('warning')
  })
})

describe('getDuplicatePoMatch', () => {
  const poRow = { 'PO Amount': '695.5', 'PO Number': '90004' }

  it('is matched when the PO is found and the amounts agree', () => {
    expect(getDuplicatePoMatch({ invoiceAmount: '695.50', poRow })).toBe(
      'matched',
    )
    expect(getDuplicatePoMatch({ invoiceAmount: 'USD 695.5', poRow })).toBe(
      'matched',
    )
  })

  it('is partial when the PO is found but the amounts differ', () => {
    expect(getDuplicatePoMatch({ invoiceAmount: '700', poRow })).toBe('partial')
  })

  it('is not matched when no PO was found', () => {
    expect(getDuplicatePoMatch({ invoiceAmount: '695.5', poRow: null })).toBe(
      'not_matched',
    )
    expect(getDuplicatePoMatch({ invoiceAmount: '695.5', poRow: {} })).toBe(
      'not_matched',
    )
  })

  it('is matched when an amount is unknown, since nothing disagrees', () => {
    expect(getDuplicatePoMatch({ poRow })).toBe('matched')
    expect(getDuplicatePoMatch({ invoiceAmount: '0', poRow })).toBe('matched')
    expect(
      getDuplicatePoMatch({ invoiceAmount: '10', poRow: { PO_Number: '1' } }),
    ).toBe('matched')
  })
})
