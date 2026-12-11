import AgentTablesEditor from '@/pages/workflows/components/settings/common/AgentTablesEditor'
import type { AgentTabProps } from '../tabs'
import { useEditState } from './editState'
import { FieldSheet, useFieldRows } from './FieldsTable'

/** The agent's tables: its Fields table and its lookup tables, each with its own save. */
export default function TablesTab({ slug }: AgentTabProps) {
  const { disabledReason, editor, status } = useEditState()
  const fields = useFieldRows(slug, Boolean(disabledReason))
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
      onRetry={editor.retry}
    />
  )
}
