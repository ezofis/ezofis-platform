import AgentTablesEditor from '@/pages/workflows/components/settings/common/AgentTablesEditor'
import type { AgentTabProps } from '../tabs'
import { useEditState } from './editState'
import FieldsTable from './FieldsTable'

/** The agent's tables: its Fields table and its lookup tables, each with its own save. */
export default function TablesTab({ slug }: AgentTabProps) {
  const { disabledReason, editor, status } = useEditState()
  return (
    <AgentTablesEditor
      disabledReason={disabledReason}
      fields={<FieldsTable disabled={Boolean(disabledReason)} slug={slug} />}
      slug={slug}
      status={status}
      onRetry={editor.retry}
    />
  )
}
