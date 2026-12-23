import { type DataTableUsage, listDeletedDataTables } from '@/api/v6/dataTables'
import workflowsApiV6 from '@/api/v6/workflows'
import { tableSource } from '@/pages/workflows/utils/agentMasters'
import {
  type AgentNodeSettings,
  setRecordSource,
} from '@/pages/workflows/utils/agentNode'

/** Whether a linked table has since been deleted. False when that cannot be told. */
export const isDeletedTable = async (tableId: string) => {
  try {
    const deleted = await listDeletedDataTables()
    return deleted.some((t) => t.id.toLowerCase() === tableId.toLowerCase())
  } catch {
    return false
  }
}

/** Every place that reads the table, one kind per line, for the delete confirmation. */
export const tableLinkLines = (
  usage: DataTableUsage,
  labels: { agents: string; forms: string; workflows: string },
) => {
  const line = (label: string, names: string[]) =>
    names.length ? `• ${label}: ${[...new Set(names)].join(', ')}` : ''
  return [
    // Names only: a step without a label comes back as its internal id.
    line(
      labels.workflows,
      usage.workflows.map((w) => w.workflowName),
    ),
    line(
      labels.forms,
      (usage.forms ?? []).map((f) => f.formName),
    ),
    line(labels.agents, [
      ...usage.agents.map((a) => a.name),
      ...usage.agentWriters,
    ]),
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * Removes the table from every workflow step that reads it as a master (PO master, vendor master) and saves those
 * workflows. Throws on the first workflow that cannot be read or saved.
 */
export const unlinkTableFromWorkflows = async (
  tableId: string,
  workflowIds: string[],
) => {
  const source = tableSource(tableId).toLowerCase()
  for (const id of new Set(workflowIds)) {
    const { data, error } = await workflowsApiV6.getWorkflowById(id, {
      skipCancellation: true,
    })
    if (error || !data) throw new Error(String(error))
    const workflowJson =
      typeof data.workflowJson === 'string'
        ? JSON.parse(data.workflowJson)
        : data.workflowJson

    let changed = false
    for (const block of workflowJson?.blocks ?? []) {
      let node = block?.settings?.agentNode as AgentNodeSettings | undefined
      if (!node) continue
      for (const [name, value] of Object.entries(node.recordSources ?? {})) {
        if (String(value).toLowerCase() !== source) continue
        node = setRecordSource(node, name, null)
        changed = true
      }
      block.settings.agentNode = node
    }
    if (!changed) continue

    const saved = await workflowsApiV6.updateWorkflow(id, {
      description: (data as { description?: string }).description ?? '',
      name: data.name ?? workflowJson.settings?.general?.name,
      workflowJson,
    })
    if (saved.error) throw new Error(String(saved.error))
  }
}
