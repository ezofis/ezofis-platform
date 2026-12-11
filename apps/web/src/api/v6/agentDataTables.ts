/** "Dynamic" tables of an agent: links to tables of Settings > Tables, saved with the agent's draft. */
import { axiosV6 } from '../axios'
import { agentDraftApi } from './agentDraft'

export interface AgentDataTable {
  columns: string[]
  description: string
  /** The table is no longer in Settings > Tables. */
  missing: boolean
  name: string
  tableId: string
  title: null | string
  /** The key column, when the agent may add and update rows. */
  writeKey?: null | string
}

interface Wire {
  name: string
  table_id: string
  columns?: string[]
  description?: string
  missing?: boolean
  title?: null | string
  write?: null | { key: string }
}

/** The short name the agent uses for a linked table: letters, digits and "_", unique within the agent. */
export const tableLinkName = (title: string, taken: string[]) => {
  const base =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^[^a-z]+|_+$/g, '')
      .slice(0, 36) || 'table'
  let name = base
  for (let n = 2; taken.includes(name); n += 1) name = `${base}_${n}`
  return name
}

/** Changes the list on top of what the server holds now, so another editor's link is not lost. */
export async function changeAgentDataTables(
  slug: string,
  change: (tables: AgentDataTable[]) => AgentDataTable[],
) {
  const now = await getAgentDataTables(slug)
  await agentDraftApi.saveSection(
    slug,
    'data_tables',
    change(now.tables).map((t) => ({
      description: t.description,
      name: t.name,
      table_id: t.tableId,
      ...(t.writeKey ? { write: { key: t.writeKey } } : {}),
    })),
    now.etag,
  )
}

export async function getAgentDataTables(slug: string) {
  const { data } = await axiosV6.get(
    `/agent-builder/agents/${encodeURIComponent(slug)}/draft/sections/data_tables`,
  )
  const body = data as { etag: string; value?: Wire[] }
  return {
    etag: body.etag,
    tables: (body.value ?? []).map((t): AgentDataTable => ({
      columns: t.columns ?? [],
      description: t.description ?? '',
      missing: Boolean(t.missing),
      name: t.name,
      tableId: t.table_id,
      title: t.title ?? null,
      writeKey: t.write?.key ?? null,
    })),
  }
}
