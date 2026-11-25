import { agentDraftApi } from '@/api/v6/agentDraft'
import AgentVersionsPanel from '@/pages/workflows/components/settings/common/AgentVersionsPanel'
import type { AgentTabProps } from '../tabs'
import { useEditState } from './editState'

/** History of saved versions, what changed, and going back (a new version). */
export default function VersionsTab({ slug }: AgentTabProps) {
  const { disabledReason, editor } = useEditState()
  if (disabledReason || !editor.server)
    return <p className='p-4 text-13 text-gray-10'>{disabledReason}</p>
  return (
    <AgentVersionsPanel
      loadDiff={(from) => agentDraftApi.getDiff(slug, from)}
      pendingDraft={editor.server.pendingDraft}
      versions={editor.history}
      onRollback={(n) => void editor.rollbackTo(n)}
    />
  )
}
