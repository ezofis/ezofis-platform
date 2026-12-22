import { agentDataApi } from '@/api/v6/agentData'
import { fetchAgentMasters } from '@/api/v6/agentRecords'

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** A step saves a table of Settings > Tables as `table:<id>`, where a master form's id would be (as SLA tables do). */
const TABLE_PREFIX = 'table:'

export const tableSource = (tableId: string) => `${TABLE_PREFIX}${tableId}`

/** One of the agent's own tables (its Tables list), by name: the agents service reads it at the revision the run uses. */
const AGENT_TABLE_PREFIX = 'agent:'

export const agentTableSource = (name: string) => `${AGENT_TABLE_PREFIX}${name}`

/** The name of the agent's own table a saved master reads, or null. */
export const sourceAgentTable = (source: unknown): null | string => {
  const text = String(source ?? '').trim()
  return text.toLowerCase().startsWith(AGENT_TABLE_PREFIX)
    ? text.slice(AGENT_TABLE_PREFIX.length)
    : null
}

/** The agent's own tables (Tables list), for a master's "Read from"; refreshed when the Tables card adds or saves one. */
export const agentOwnTablesQuery = (slug: string) => ({
  enabled: !!slug,
  queryKey: ['agent-builder', 'own-tables', slug],
  queryFn: async () => (await agentDataApi.overview(slug)).tables,
})

/** The table id of a saved master, or null when it names a master form. */
export const sourceTableId = (source: unknown): null | string => {
  const text = String(source ?? '').trim()
  return text.toLowerCase().startsWith(TABLE_PREFIX)
    ? text.slice(TABLE_PREFIX.length)
    : null
}

/** A connected system (QuickBooks) the PO master is read from live, by the tenant's connection id. */
const CONNECTOR_PREFIX = 'connector:'

export const connectorSource = (connectorId: string) =>
  `${CONNECTOR_PREFIX}${connectorId}`

/** The connection id of a saved master read live, or null. */
export const sourceConnectorId = (source: unknown): null | string => {
  const text = String(source ?? '').trim()
  return text.toLowerCase().startsWith(CONNECTOR_PREFIX)
    ? text.slice(CONNECTOR_PREFIX.length)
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
