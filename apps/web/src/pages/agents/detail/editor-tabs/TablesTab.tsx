import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  changeAgentDataTables,
  getAgentDataTables,
  tableLinkName,
} from '@/api/v6/agentDataTables'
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
  const sharedKey = ['agent-data-tables', slug]
  const shared = useQuery({
    queryKey: sharedKey,
    queryFn: () => getAgentDataTables(slug),
  })
  const saveShared = async (
    change: Parameters<typeof changeAgentDataTables>[1],
  ) => {
    await changeAgentDataTables(slug, change)
    await client.invalidateQueries({ queryKey: sharedKey })
    refreshAgent()
  }
  return (
    <AgentTablesEditor
      disabledReason={disabledReason}
      slug={slug}
      status={status}
      dynamic={{
        tables: shared.data?.tables ?? [],
        link: (table, taken = []) =>
          saveShared((now) => {
            // Linking a table again only renames its link.
            const before = now.find((x) => x.tableId === table.id)
            const others = now.filter((x) => x.tableId !== table.id)
            return [
              ...others,
              {
                columns: [],
                description: table.name,
                missing: false,
                name: tableLinkName(table.name, [
                  ...others.map((x) => x.name),
                  ...taken,
                  ...fields.taken,
                ]),
                tableId: table.id,
                title: table.name,
                writeKey: before?.writeKey,
              },
            ]
          }),
        unlink: (name) =>
          saveShared((now) => now.filter((x) => x.name !== name)),
        setWriteKey: (name, writeKey) =>
          saveShared((now) =>
            now.map((x) => (x.name === name ? { ...x, writeKey } : x)),
          ),
      }}
      fields={{
        counts: fields.counts,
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
