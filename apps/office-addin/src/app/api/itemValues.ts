import type { FormField } from './save'

// Values of a document stored in EZOFIS, for saving a new version of it (Word's Save as new version).

const norm = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, '')
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A stored value as the form shows it: dates as yyyy-MM-dd, booleans as true/false, empty as ''. */
function asFormValue(field: FormField, value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  const text = String(value).trim()
  if (field.kind === 'date') return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : text
  if (field.kind === 'datetime') return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text) ? text.slice(0, 16) : text
  return text
}

/**
 * The form values of an EZOFIS document, from its stored columns (`GET …/items/{itemId}` fields). Column names are
 * matched to the fields' column or display names ignoring case, spaces and underscores.
 */
export function itemFieldValues(fields: FormField[], stored: Record<string, unknown>): Record<string, string> {
  const byKey = new Map(Object.entries(stored).map(([k, v]) => [norm(k), v]))
  const out: Record<string, string> = {}
  for (const f of fields) {
    const key = [f.sqlColumnName, f.name].map((k) => norm(k ?? '')).find((k) => k && byKey.has(k))
    if (!key) continue
    const value = asFormValue(f, byKey.get(key))
    if (value) out[f.name] = value
  }
  return out
}

/** Who saved the document last, when EZOFIS stores a readable name for it (never an id). */
export function lastSavedBy(stored: Record<string, unknown>): string {
  const keys = ['modifiedbyname', 'updatedbyname', 'lastmodifiedbyname', 'modifiedby', 'updatedby', 'lastmodifiedby', 'createdbyname', 'createdby']
  const byKey = new Map(Object.entries(stored).map(([k, v]) => [norm(k), v]))
  for (const k of keys) {
    const v = byKey.get(k)
    if (typeof v === 'string' && v.trim() && !GUID.test(v.trim())) return v.trim()
  }
  return ''
}
