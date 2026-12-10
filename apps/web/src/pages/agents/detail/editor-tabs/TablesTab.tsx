import AgentTablesEditor from '@/pages/workflows/components/settings/common/AgentTablesEditor'
import type { AgentTabProps } from '../tabs'
import { useEditState } from './editState'
import FieldsTable from './FieldsTable'

/** The agent's field list first, then its tables as grids; each has its own save and history. */
export default function TablesTab({ slug }: AgentTabProps) {
  const { disabledReason, editor, status } = useEditState()
  return (
    <div className='flex flex-col gap-3'>
      <FieldsTable slug={slug} />
      <AgentTablesEditor
        disabledReason={disabledReason}
        slug={slug}
        status={status}
        onRetry={editor.retry}
      />
    </div>
  )
}
