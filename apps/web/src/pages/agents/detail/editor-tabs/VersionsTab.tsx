import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { agentDraftApi } from '@/api/v6/agentDraft'
import { agentEvaluationKeys } from '@/api/v6/agentEvaluation'
import { readinessKey } from '@/api/v6/agentReadiness'
import AgentVersionsPanel from '@/pages/workflows/components/settings/common/AgentVersionsPanel'
import SettingCard from '@/pages/workflows/components/settings/common/SettingCard'
import type { AgentTabProps } from '../tabs'
import { useEditState } from './editState'

/** History of saved versions, what changed, and going back (a new version). */
export default function VersionsTab({ slug }: AgentTabProps) {
  const { t } = useLingui()
  const { disabledReason, editor } = useEditState()
  const client = useQueryClient()
  if (disabledReason || !editor.server)
    return <p className='p-4 text-13 text-gray-10'>{disabledReason}</p>
  const count = editor.history.length
  // The header and the publish bar read their own data: a draft that is gone has to leave them too.
  const goBack = async (version: number) => {
    if (!(await editor.rollbackTo(version))) return
    await Promise.all(
      [
        ['agents-overview'],
        readinessKey(slug),
        agentEvaluationKeys.all(slug),
      ].map((queryKey) => client.invalidateQueries({ queryKey })),
    )
  }
  return (
    <SettingCard
      description={t`Every save makes a new version. Pick one to see what changed, or go back to it.`}
      icon='lucide:history'
      iconClassName='text-blue-10'
      title={t`Versions`}
      status={
        count === 0
          ? undefined
          : count === 1
            ? t`1 version`
            : t`${count} versions`
      }
    >
      <AgentVersionsPanel
        loadDiff={(from) => agentDraftApi.getDiff(slug, from)}
        pendingDraft={editor.server.pendingDraft}
        versions={editor.history}
        onRollback={(n) => void goBack(n)}
      />
    </SettingCard>
  )
}
