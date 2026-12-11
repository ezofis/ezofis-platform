import { useQueryClient } from '@tanstack/react-query'
import { agentEvaluationKeys } from '@/api/v6/agentEvaluation'
import { readinessKey } from '@/api/v6/agentReadiness'
import AgentTablesEditor from '@/pages/workflows/components/settings/common/AgentTablesEditor'
import { agentDraftKey } from '@/pages/workflows/hooks/useAgentDraftEditor'
import type { AgentTabProps } from '../tabs'
import { useEditState } from './editState'
import { FieldSheet, useFieldRows } from './FieldsTable'

/** The agent's tables: its Fields table and its lookup tables, each with its own save. */
export default function TablesTab({ slug }: AgentTabProps) {
  const { disabledReason, editor, status } = useEditState()
  const fields = useFieldRows(slug, Boolean(disabledReason))
  const client = useQueryClient()
  // The header says whether changes wait to be published; undoing one removes the draft.
  const refreshAgent = () => {
    for (const queryKey of [
      ['agents-overview'],
      agentDraftKey(slug),
      readinessKey(slug),
      agentEvaluationKeys.all(slug),
    ])
      void client.invalidateQueries({ queryKey })
  }
  return (
    <AgentTablesEditor
      disabledReason={disabledReason}
      slug={slug}
      status={status}
      fields={{
        groups: fields.groups,
        taken: fields.taken,
        sheet: (group) => <FieldSheet group={group} state={fields} />,
        onCreate: (group, rows) => fields.addTable(group, rows),
      }}
      onChanged={refreshAgent}
      onRetry={editor.retry}
    />
  )
}
