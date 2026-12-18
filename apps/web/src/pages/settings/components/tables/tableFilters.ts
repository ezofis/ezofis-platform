import type { DataTableColumn } from '@/api/v6/dataTables'

/** One column's filter, as the rows API takes it. */
export type DataTableColumnFilter = {
  contains?: string
  exact?: string
  from?: string
  key: string
  to?: string
}

/** The date presets offered in a Date column's filter. */
export const DATE_PRESETS = [
  'today',
  'yesterday',
  'this_week',
  'last_week',
  'this_month',
  'last_month',
  'last_3_months',
  'this_year',
] as const

const pad = (value: number) => String(value).padStart(2, '0')

const iso = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`

/** yyyy-MM-dd from a picker value (a date, an ISO text or dd-mmm-yyyy), or '' when it is not a date. */
const toDay = (value: string) => {
  const text = value.trim()
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10)
  const parsed = new Date(text)
  return Number.isNaN(parsed.getTime()) ? '' : iso(parsed)
}

/** Turns what the filter bar holds (column key → value) into the filters the rows API takes. */
export function buildColumnFilters(
  columns: DataTableColumn[],
  values: Record<string, string>,
): DataTableColumnFilter[] {
  const filters: DataTableColumnFilter[] = []
  for (const column of columns) {
    const value = (values[column.key] || '').trim()
    if (!value) continue
    if (column.type === 'BOOLEAN') {
      filters.push({ exact: value, key: column.key })
    } else if (column.type === 'NUMBER' || column.type === 'CURRENCY') {
      if (value.startsWith('custom:')) {
        // custom:min-max, where min may itself be negative.
        const match = /^custom:(-?[\d.]+)-(-?[\d.]+)$/.exec(value)
        if (match)
          filters.push({ from: match[1], key: column.key, to: match[2] })
      } else {
        filters.push({ exact: value, key: column.key })
      }
    } else if (column.type === 'DATE' || column.type === 'DATETIME') {
      const range = dateRangeOf(value)
      if (range)
        filters.push({
          from: range.from || undefined,
          key: column.key,
          to: range.to || undefined,
        })
    } else if (column.type !== 'TABLE') {
      filters.push({ contains: value, key: column.key })
    }
  }
  return filters
}

/** The first and last day (yyyy-MM-dd) a date filter value covers: a preset or custom:start_end. */
export function dateRangeOf(
  value: string,
  now = new Date(),
): { from: string; to: string } | null {
  if (value.startsWith('custom:')) {
    const [start = '', end = ''] = value.slice(7).split('_')
    const from = toDay(start)
    const to = toDay(end)
    return from || to ? { from, to } : null
  }
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const day = (offset: number, base = today) =>
    new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset)
  const monthStart = (offset: number) =>
    new Date(today.getFullYear(), today.getMonth() + offset, 1)
  switch (value) {
    case 'last_3_months':
      return {
        from: iso(
          new Date(today.getFullYear(), today.getMonth() - 3, today.getDate()),
        ),
        to: iso(today),
      }
    case 'last_month':
      return { from: iso(monthStart(-1)), to: iso(day(-1, monthStart(0))) }
    case 'last_week': {
      const start = day(-today.getDay() - 7)
      return { from: iso(start), to: iso(day(6, start)) }
    }
    case 'this_month':
      return { from: iso(monthStart(0)), to: iso(day(-1, monthStart(1))) }
    case 'this_week': {
      const start = day(-today.getDay())
      return { from: iso(start), to: iso(day(6, start)) }
    }
    case 'this_year':
      return {
        from: `${today.getFullYear()}-01-01`,
        to: `${today.getFullYear()}-12-31`,
      }
    case 'today':
      return { from: iso(today), to: iso(today) }
    case 'yesterday':
      return { from: iso(day(-1)), to: iso(day(-1)) }
    default:
      return null
  }
}
