/**
 * One place for "how many days until this invoice is due", shared by the
 * inbox cards, the table column and the request overview so they agree.
 *
 * - "Today" is the user's local date (not UTC, which is a day behind in the
 *   early morning in India).
 * - Dates are parsed in the formats invoices use (2026-12-17, 12/17/26,
 *   17/12/2026, 17-Dec-2026, Dec 17 2026, ...).
 * - With no usable due date, the due date is invoice date + payment-terms
 *   days, instead of showing the raw terms number as "days left".
 */

const DAY_MS = 24 * 60 * 60 * 1000
const MONTHS = [
  'jan',
  'feb',
  'mar',
  'apr',
  'may',
  'jun',
  'jul',
  'aug',
  'sep',
  'oct',
  'nov',
  'dec',
]

const localDay = (y: number, m: number, d: number): Date | null => {
  const date = new Date(y, m, d)
  return date.getFullYear() === y &&
    date.getMonth() === m &&
    date.getDate() === d
    ? date
    : null
}

const fullYear = (y: string) =>
  y.length === 2 ? 2000 + Number(y) : Number(y)

/** Parses an invoice date string to local midnight, or null. */
export const parseInvoiceDate = (value: unknown): Date | null => {
  if (value == null) return null
  const s = String(value).trim()
  if (!s || s === '-') return null

  // 2026-12-17 or 2026-12-17T00:00:00Z: use the date part as written.
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s)
  if (m) return localDay(Number(m[1]), Number(m[2]) - 1, Number(m[3]))

  // 12/17/26, 12-17-2026, 17/12/2026 (day first when the first part > 12)
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(s)
  if (m) {
    const a = Number(m[1])
    const b = Number(m[2])
    const y = fullYear(m[3])
    return a > 12 ? localDay(y, b - 1, a) : localDay(y, a - 1, b)
  }

  // 17-Dec-2026 / 17 Dec 2026
  m = /^(\d{1,2})[-\s]([A-Za-z]{3,})\.?[-\s,]+(\d{4})$/.exec(s)
  if (m) {
    const month = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase())
    if (month >= 0) return localDay(Number(m[3]), month, Number(m[1]))
  }

  // Dec 17 2026 / December 17, 2026
  m = /^([A-Za-z]{3,})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})$/.exec(s)
  if (m) {
    const month = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase())
    if (month >= 0) return localDay(Number(m[3]), month, Number(m[2]))
  }

  const parsed = new Date(s)
  if (Number.isNaN(parsed.getTime())) return null
  return localDay(parsed.getFullYear(), parsed.getMonth(), parsed.getDate())
}

/** Today at local midnight. */
export const localToday = (): Date => {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate())
}

/** Whole days from today to the date (negative once it has passed). */
export const daysFromToday = (date: Date): number =>
  Math.round((date.getTime() - localToday().getTime()) / DAY_MS)

/** Number of days in payment terms like "Net 30" or "31", or null. */
export const termsToDays = (terms: unknown): number | null => {
  const match = /\d+/.exec(String(terms ?? ''))
  return match ? Number.parseInt(match[0], 10) : null
}

/**
 * Days left until the invoice is due (negative = overdue), or null when it
 * can't be known. Uses the due date; without one, invoice date + terms days.
 */
export const resolveDaysUntilDue = (
  dueDate: unknown,
  terms?: unknown,
  invoiceDate?: unknown,
): number | null => {
  const due = parseInvoiceDate(dueDate)
  if (due) return daysFromToday(due)

  const invoice = parseInvoiceDate(invoiceDate)
  const termDays = termsToDays(terms)
  if (invoice && termDays !== null) {
    const computed = new Date(invoice)
    computed.setDate(computed.getDate() + termDays)
    return daysFromToday(computed)
  }
  return null
}
