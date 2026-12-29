import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  changeAgentDataTables,
  getAgentDataTables,
  tableLinkName,
} from '@/api/v6/agentDataTables'
import AgentTablesEditor from '@/pages/workflows/components/settings/common/AgentTablesEditor'
import type { AgentTabProps } from '../tabs'
import { useAgentDetail } from '../AgentDetailContext'
import ConnectedInWorkflows from './ConnectedInWorkflows'
import { useEditState } from './editState'
import { FieldSheet, useFieldRows } from './FieldsTable'
import { useRefreshAgent } from './useRefreshAgent'

/** The agent's tables: its Fields table and its lookup tables, each with its own save. */
export default function TablesTab({ slug }: AgentTabProps) {
  const { disabledReason, editor, status } = useEditState()
  const fields = useFieldRows(slug, Boolean(disabledReason))
  const client = useQueryClient()
  const refreshAgent = useRefreshAgent(slug)
  const usedBy = useAgentDetail().session.editor.server?.usedBy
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
    <div className='flex flex-col gap-4'>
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
      <ConnectedInWorkflows
        disabledReason={disabledReason}
        slug={slug}
        usedBy={usedBy}
        onSaved={refreshAgent}
      />
    </div>
  )
}
