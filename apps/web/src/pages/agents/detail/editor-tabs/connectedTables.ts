import type { AgentUsage } from '@/api/v6/agentDraft'
import {
  masterLabel,
  sourceAgentTable,
  sourceConnectorId,
  sourceTableId,
} from '@/pages/workflows/utils/agentMasters'

export interface ConnectedEntry {
  /** The step's block id: what the Edit panel saves to. Empty from an older API. */
  activityId: string
  ownCopy: boolean
  /** Every master this step saved, for the Edit panel. */
  recordSources: Record<string, string>
  source: ConnectedSource
  /** The step's name, only when the workflow has more than one step on this agent. */
  stepName: string
  workflowId: string
  workflowName: string
}

export interface ConnectedMasterRow {
  entries: ConnectedEntry[]
  label: string
  name: string
}

/** What one workflow step reads for one master. */
export type ConnectedSource =
  | { kind: 'agentTable'; name: string }
  | { kind: 'connector' }
  | { kind: 'default' }
  | { kind: 'form' }
  | { kind: 'missingTable' }
  | { kind: 'table'; name: string }

/** A saved source in words: a table of Settings > Tables (by name), the agent's own table, a live system or a master form. */
export const describeSource = (
  source: string | undefined,
  tableNames: ReadonlyMap<string, string>,
): ConnectedSource => {
  if (!source) return { kind: 'default' }
  const tableId = sourceTableId(source)
  if (tableId) {
    const name = tableNames.get(tableId.toLowerCase())
    return name ? { kind: 'table', name } : { kind: 'missingTable' }
  }
  const own = sourceAgentTable(source)
  if (own) return { kind: 'agentTable', name: own }
  if (sourceConnectorId(source)) return { kind: 'connector' }
  return { kind: 'form' }
}

/**
 * One row per master the agent reads, each with what every workflow step on the agent connected to it. Masters a step saved
 * that the agent no longer names are listed after the agent's own, so nothing a workflow uses is hidden.
 */
export const connectedTableRows = (
  masters: readonly string[],
  usedBy: AgentUsage | null | undefined,
  tableNames: ReadonlyMap<string, string>,
): ConnectedMasterRow[] => {
  const steps = (usedBy?.items ?? []).flatMap((item) =>
    item.steps.map((step) => ({
      ...step,
      shared: item.steps.length > 1,
      workflowId: item.workflowId,
      workflowName: item.workflowName,
    })),
  )
  const names = [...masters]
  const known = new Set(names)
  for (const step of steps)
    for (const master of Object.keys(step.recordSources))
      if (!known.has(master)) {
        known.add(master)
        names.push(master)
      }

  return names.map((name) => ({
    entries: steps.map((step) => ({
      activityId: step.activityId,
      ownCopy: step.ownCopy,
      recordSources: step.recordSources,
      source: describeSource(step.recordSources[name], tableNames),
      stepName: step.shared ? step.nodeName : '',
      workflowId: step.workflowId,
      workflowName: step.workflowName,
    })),
    label: masterLabel(name),
    name,
  }))
}
