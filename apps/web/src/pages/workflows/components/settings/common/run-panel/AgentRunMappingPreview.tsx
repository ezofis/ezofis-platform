import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import {
  agentMappingEditorApi,
  type PreviewStatus,
} from '@/api/v6/agentMappingEditor'
import type { AgentNodeSettings } from '../../../../utils/agentNode'
import { PreviewRow } from '../AgentMappingPreview'

/** How the values of this run would land on the bound form: the mapping dry run of the form mapping editor, on the run just made. Writes nothing. */
export default function AgentRunMappingPreview({
  agent,
  runId,
}: {
  agent: AgentNodeSettings
  runId: string
}) {
  const { t } = useLingui()
  const preview = useQuery({
    enabled: Boolean(runId && agent.form?.formId),
    queryKey: ['agent-run-panel', 'mapping', runId, agent.form?.formId],
    retry: false,
    staleTime: Infinity,
    queryFn: () => agentMappingEditorApi.preview(agent, runId),
  })
  if (!agent.form?.formId) return null
  const statusText: Record<PreviewStatus, string> = {
    calculated: t`Calculated by the form`,
    kept_protected: t`Kept`,
    no_value: t`No value from the agent`,
    not_written: t`Not written`,
    unknown_control: t`Not on the form`,
    written: t`Would be written`,
  }
  return (
    <div className='space-y-1.5' data-testid='run-mapping-preview'>
      <div className='text-12 font-medium text-gray-12'>{t`How this would fill the form`}</div>
      <p className='text-11 text-gray-9'>{t`Nothing is written. This only shows what each field would receive.`}</p>
      {preview.isLoading ? (
        <p className='text-11 text-gray-9'>{t`Checking...`}</p>
      ) : null}
      {preview.isError ? (
        <p className='text-11 text-gray-9'>{t`There is no answer to show on the form for this run.`}</p>
      ) : null}
      {preview.data?.outputFromReview ? (
        <p className='text-11 text-orange-11'>{t`This run went to review. The preview uses the answer it was sent for review with.`}</p>
      ) : null}
      {preview.data?.rows.map((row, i) => (
        <PreviewRow
          key={i}
          row={row}
          status={statusText[row.status] ?? row.status}
        />
      ))}
    </div>
  )
}
