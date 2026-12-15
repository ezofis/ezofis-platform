// Date helpers for the DatePicker. Values are ISO dates (yyyy-MM-dd), as the native date input gave them and as the
// V6 API takes them; people see and type DD-MM-YYYY (UI guide §0).

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']

const pad = (n: number) => String(n).padStart(2, '0')

/** A local calendar day as yyyy-MM-dd. */
export function toIso(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** yyyy-MM-dd → a local Date at midnight, or null. */
export function fromIso(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  if (!m) return null
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return d.getMonth() === Number(m[2]) - 1 ? d : null
}

/** yyyy-MM-dd → DD-MM-YYYY, or '' when it isn't a date. */
export function displayDate(iso: string): string {
  const d = fromIso(iso)
  return d ? `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()}` : ''
}

/**
 * What someone typed → yyyy-MM-dd, or null when it isn't a real date. Day first, as shown: 7-12-2026, 07/12/2026,
 * 07.12.26; an ISO date (2026-12-07) is accepted too.
 */
export function parseTyped(text: string): string | null {
  const t = text.trim()
  if (!t) return null
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(t)
  const dmy = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(t)
  const [y, m, d] = iso ? [Number(iso[1]), Number(iso[2]), Number(iso[3])] : dmy ? [Number(dmy[3]), Number(dmy[2]), Number(dmy[1])] : [NaN, NaN, NaN]
  const year = y < 100 ? 2000 + y : y
  const date = new Date(year, m - 1, d)
  if (Number.isNaN(date.getTime()) || date.getFullYear() !== year || date.getMonth() !== m - 1 || date.getDate() !== d) return null
  return toIso(date)
}

/** The 42 days (6 weeks, Sunday first) shown for a month, with the days of the months around it. */
export function monthGrid(year: number, month: number): { iso: string; day: number; outside: boolean }[] {
  const first = new Date(year, month, 1)
  const start = new Date(year, month, 1 - first.getDay())
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i)
    return { iso: toIso(d), day: d.getDate(), outside: d.getMonth() !== month }
  })
}
