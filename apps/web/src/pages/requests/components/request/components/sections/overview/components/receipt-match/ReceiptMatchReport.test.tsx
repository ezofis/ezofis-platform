// @vitest-environment jsdom
import { i18n } from '@lingui/core'
import { I18nProvider } from '@lingui/react'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { receiptMatchingOf, receiptTone } from './receiptMatching'
import ReceiptMatchReport from './ReceiptMatchReport'

i18n.loadAndActivate({ locale: 'en', messages: {} })

const block = {
  lines: [
    {
      billed: 10,
      description: 'Chair',
      line_no: 1,
      received: 6,
      status: 'SHORT',
    },
    {
      billed: 1,
      description: 'Freight',
      line_no: 2,
      received: 0,
      status: 'NOT_GOODS',
    },
  ],
  reason: 'Billed 10, received 6 of Chair.',
  receipts: [{ receipt_date: '2026-11-02', receipt_number: 'GR-1' }],
  status: 'BILLED_MORE',
}

describe('receiptMatchingOf', () => {
  it('is null for a ticket without a goods receipt check', () => {
    expect(receiptMatchingOf(undefined)).toBeNull()
    expect(receiptMatchingOf({ receipt_matching: null })).toBeNull()
    expect(receiptMatchingOf({ receipt_matching: {} })?.lines).toEqual([])
  })

  it('warns unless everything billed was received or nothing had to be', () => {
    expect(
      ['MATCHED', 'NOT_NEEDED', 'NO_RECEIPT', 'BILLED_MORE'].map(receiptTone),
    ).toEqual(['success', 'default', 'warning', 'warning'])
  })
})

describe('ReceiptMatchReport', () => {
  it('shows billed and received for each line, and the receipts', () => {
    const matching = receiptMatchingOf({ receipt_matching: block })
    render(
      <I18nProvider i18n={i18n}>
        {matching && <ReceiptMatchReport matching={matching} />}
      </I18nProvider>,
    )
    expect(screen.getByText(/GR-1 · 2026-11-02/)).toBeTruthy()
    expect(screen.getByText('Billed 10, received 6 of Chair.')).toBeTruthy()
    const [, chair, freight] = screen.getAllByRole('row')
    expect(chair.textContent).toContain('Chair106')
    expect(freight.textContent).toContain('Freight1-')
  })
})
