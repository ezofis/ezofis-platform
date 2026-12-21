import { fetchAgentMasters } from '@/api/v6/agentRecords'

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A step saves a table of Settings > Tables as `table:<id>`, where a master form's id would be (as SLA tables do). */
const TABLE_PREFIX = 'table:'

export const tableSource = (tableId: string) => `${TABLE_PREFIX}${tableId}`

/** The table id of a saved master, or null when it names a master form. */
export const sourceTableId = (source: unknown): null | string => {
  const text = String(source ?? '').trim()
  return text.toLowerCase().startsWith(TABLE_PREFIX)
    ? text.slice(TABLE_PREFIX.length)
    : null
}

export interface MasterFormItem {
  name: string
  formId?: number | string
  id?: number | string
}

/** The form id the agents service accepts (a GUID), whichever field of the form list holds it. */
export const masterFormGuid = (f: MasterFormItem): null | string =>
  [f.formId, f.id].map((v) => String(v ?? '')).find((v) => GUID.test(v)) ?? null

/** `vendor_master` -> `Vendor master`, `po_master` -> `PO master`. */
export const masterLabel = (name: string) => {
  const text = name.replace(/_/g, ' ').trim()
  return (text.charAt(0).toUpperCase() + text.slice(1)).replace(
    /^(gl|po)\b/i,
    (word) => word.toUpperCase(),
  )
}

/** The masters an agent reads (``fetchAgentMasters``), shared with the Tables card so it knows whether to say "no tables". */
export const agentMastersQuery = (slug: string) => ({
  enabled: !!slug,
  queryKey: ['agent-builder', 'masters', slug],
  queryFn: () => fetchAgentMasters(slug),
})

/**
 * One short line from a master's description for the table: the sentence after "The PO master." The full text is the
 * row name's tooltip.
 */
export const shortDescription = (description: string): string => {
  const sentences = description
    .split(/(?<=\.)\s+/)
    .map((s) => s.trim())
    .filter(Boolean)
  const rest = sentences.filter(
    (s) => !/^the\b[^.]*\bmaster\b[^.]*\.$/i.test(s) || s.length > 60,
  )
  return rest[0] ?? sentences[0] ?? ''
}
