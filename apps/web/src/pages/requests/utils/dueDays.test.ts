import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  parseInvoiceDate,
  resolveDaysUntilDue,
  termsToDays,
} from './dueDays'

describe('dueDays', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    // 17 Nov 2026, early morning local time (UTC would still say 16 Nov in IST)
    vi.setSystemTime(new Date(2026, 10, 17, 2, 0, 0))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('parses the date formats invoices use', () => {
    const dec17 = new Date(2026, 11, 17).getTime()
    for (const s of [
      '2026-12-17',
      '2026-12-17T00:00:00Z',
      '12/17/26',
      '12/17/2026',
      '17/12/2026',
      '17-Dec-2026',
      'Dec 17 2026',
      'December 17, 2026',
    ]) {
      expect(parseInvoiceDate(s)?.getTime(), s).toBe(dec17)
    }
    expect(parseInvoiceDate('-')).toBeNull()
    expect(parseInvoiceDate('not a date')).toBeNull()
  })

  it('counts days from the local today to the due date', () => {
    expect(resolveDaysUntilDue('2026-12-17', '31')).toBe(30)
    expect(resolveDaysUntilDue('12/17/26')).toBe(30)
    expect(resolveDaysUntilDue('2026-11-15')).toBe(-2)
  })

  it('uses invoice date + terms when there is no due date', () => {
    expect(resolveDaysUntilDue('-', '31', '11/15/26')).toBe(29)
    expect(resolveDaysUntilDue('', 'Net 30', '2026-11-15')).toBe(28)
  })

  it('does not show the raw terms as days left', () => {
    expect(resolveDaysUntilDue('-', '31')).toBeNull()
    expect(resolveDaysUntilDue('-', 'Net One Month', '2026-11-15')).toBeNull()
  })

  it('reads the number of days from payment terms', () => {
    expect(termsToDays('Net 30')).toBe(30)
    expect(termsToDays('31')).toBe(31)
    expect(termsToDays('Net One Month')).toBeNull()
  })
})
