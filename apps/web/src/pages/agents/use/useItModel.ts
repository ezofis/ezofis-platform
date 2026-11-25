import { getFlowBlocks } from '@/features/sub-workflow/utils/permissions'

export interface WorkflowStepOption {
  id: string
  name: string
}

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

/**
 * The steps of a saved workflow a person can put the agent after, for the
 * picker only: every step except an end (an end has no way out). The name is
 * the one the editor shows (`settings.label`, else `name`, else the id), the
 * same rule as the server's `StepName`. Whether the step really fits is
 * decided by `POST use/attach`, which answers in plain words.
 *
 * TODO(use-api): a `GET agents/{slug}/use/steps?workflowId=` route would let
 * the server list these (and MCP clients too) instead of the browser reading
 * the definition.
 */
export const stepOptions = (workflow: unknown): WorkflowStepOption[] =>
  getFlowBlocks(workflow)
    .map(rec)
    .filter((b) => str(b.id) && str(b.type).toUpperCase() !== 'END')
    .map((b) => ({
      id: str(b.id),
      name: str(rec(b.settings).label) || str(b.name) || str(b.id),
    }))

/** Group where-used rows (one per agent step) by workflow, keeping server order. */
export const groupByWorkflow = <T extends { workflowId: string }>(
  rows: T[],
): { rows: T[]; workflowId: string }[] => {
  const groups: { rows: T[]; workflowId: string }[] = []
  for (const row of rows) {
    const group = groups.find((g) => g.workflowId === row.workflowId)
    if (group) group.rows.push(row)
    else groups.push({ rows: [row], workflowId: row.workflowId })
  }
  return groups
}
