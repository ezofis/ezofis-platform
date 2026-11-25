import AgentTablesEditor from '@/pages/workflows/components/settings/common/AgentTablesEditor'
import type { AgentTabProps } from '../tabs'
import { useEditState } from './editState'

/** Tables and rule books as grids; they have their own save and history. */
export default function TablesTab({ slug }: AgentTabProps) {
  const { disabledReason, editor, status } = useEditState()
  return (
    <AgentTablesEditor
      disabledReason={disabledReason}
      slug={slug}
      status={status}
      onRetry={editor.retry}
    />
  )
}
