import { isDateType, itemFieldValue, type FilterField, type ItemQuery, type RepositoryItem } from '../api/items'
import { displayDate, toIso } from '../ui/dates'

// Find's filters, as the V6 web app's filter bar does them (apps/web CustomFilter + FilterMenus, FolderFilterBar):
// a pill per field from the repository's filter fields, the first few shown and the rest under More filters; list
// fields take several values, date and number fields a range. The API filters exact values (several per field) and
// the document date; ranges on other fields are checked here on the rows the API returns.

/** The document date: filtered by the API itself (dateFrom / dateTo), in every repository. */
export const DOC_DATE: FilterField = { name: 'Document date', sqlColumnName: '__date', dataType: 'DATE' }

/**
 * Field pills shown before any is set. None: the bar starts with Repository and Document date only, so it fits the
 * pane; every other field is under More filters and gets its own pill once set.
 */
export const VISIBLE_FIELDS = 0

export type FieldKind = 'list' | 'date' | 'number'

export function fieldKind(field: FilterField): FieldKind {
  if (isDateType(field.dataType)) return 'date'
  if (/number|currency|amount|decimal|integer/i.test(field.dataType ?? '')) return 'number'
  return 'list'
}

export interface Range {
  /** yyyy-MM-dd for dates, a number as text for numbers; '' = open. */
  from: string
  to: string
  /** The date preset it came from (V6's list), for the pill's label. */
  preset?: string
}

export interface FilterState {
  /** List fields: the values chosen (any of them matches). */
  values: Record<string, string[]>
  /** Date and number fields (and the document date). */
  ranges: Record<string, Range>
}

export const NO_FILTERS: FilterState = { values: {}, ranges: {} }

export function hasFilters(state: FilterState): boolean {
  return Object.values(state.values).some((v) => v.length > 0) || Object.keys(state.ranges).length > 0
}

export function isActive(state: FilterState, field: FilterField): boolean {
  return (state.values[field.name]?.length ?? 0) > 0 || !!state.ranges[field.name]
}

/** The fields shown as pills (list fields first, as V6 orders them) and the rest for More filters. */
export function splitFields(fields: FilterField[], state: FilterState): { pills: FilterField[]; more: FilterField[] } {
  const ordered = [...fields.filter((f) => fieldKind(f) === 'list'), ...fields.filter((f) => fieldKind(f) !== 'list')]
  const pills = ordered.slice(0, VISIBLE_FIELDS)
  // A filter set from More filters gets its own pill, so it can be seen and removed.
  for (const f of ordered.slice(VISIBLE_FIELDS)) if (isActive(state, f)) pills.push(f)
  return { pills, more: ordered.filter((f) => !pills.includes(f)) }
}

/** V6's date presets (utils/filterUtils DEFAULT_DATE_RANGE_OPTIONS), as day ranges. */
export const DATE_PRESETS = [
  { value: 'today', label: 'Today' },
  { value: 'tomorrow', label: 'Tomorrow' },
  { value: 'this_week', label: 'This week' },
  { value: 'next_7_days', label: 'Next 7 days' },
  { value: 'this_month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
] as const

export function presetRange(preset: string, today = new Date()): Range {
  const day = (offset: number) => toIso(new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset))
  const y = today.getFullYear()
  const m = today.getMonth()
  switch (preset) {
    case 'today':
      return { from: day(0), to: day(0), preset }
    case 'tomorrow':
      return { from: day(1), to: day(1), preset }
    case 'this_week':
      return { from: day(-today.getDay()), to: day(6 - today.getDay()), preset }
    case 'next_7_days':
      return { from: day(0), to: day(6), preset }
    case 'this_month':
      return { from: toIso(new Date(y, m, 1)), to: toIso(new Date(y, m + 1, 0)), preset }
    case 'last_month':
      return { from: toIso(new Date(y, m - 1, 1)), to: toIso(new Date(y, m, 0)), preset }
    default:
      return { from: '', to: '' }
  }
}

/** What an active pill says after its name: one value, "3 selected", a preset or a range. */
export function pillValue(state: FilterState, field: FilterField): string {
  const values = state.values[field.name] ?? []
  if (values.length === 1) return values[0]!
  if (values.length > 1) return `${values.length} selected`
  const range = state.ranges[field.name]
  if (!range) return ''
  if (range.preset) return DATE_PRESETS.find((p) => p.value === range.preset)?.label ?? ''
  const show = (v: string) => (fieldKind(field) === 'date' ? displayDate(v) : v)
  if (range.from && range.to) return `${show(range.from)} – ${show(range.to)}`
  return range.from ? `from ${show(range.from)}` : `until ${show(range.to)}`
}

/** The API's part: exact values for list fields (several per field), and the document date range. */
export function queryParts(state: FilterState): Pick<ItemQuery, 'filters' | 'dateFrom' | 'dateTo'> {
  const filters = Object.fromEntries(Object.entries(state.values).filter(([, v]) => v.length > 0))
  const doc = state.ranges[DOC_DATE.name]
  return { filters, dateFrom: doc?.from || undefined, dateTo: doc?.to || undefined }
}

/** Ranges the API can't apply (any date or number field but the document date): checked on each returned row. */
export function localRanges(state: FilterState): [string, Range][] {
  return Object.entries(state.ranges).filter(([name]) => name !== DOC_DATE.name)
}

export function matchesRanges(item: RepositoryItem, ranges: [string, Range][], fields: FilterField[]): boolean {
  return ranges.every(([name, range]) => {
    const field = fields.find((f) => f.name === name)
    if (!field) return true
    const raw = itemFieldValue(item, field)
    if (!raw) return false
    if (fieldKind(field) === 'date') {
      const day = raw.slice(0, 10)
      return (!range.from || day >= range.from) && (!range.to || day <= range.to)
    }
    const n = Number(raw.replace(/[^0-9.-]/g, ''))
    if (Number.isNaN(n)) return false
    return (!range.from || n >= Number(range.from)) && (!range.to || n <= Number(range.to))
  })
}
