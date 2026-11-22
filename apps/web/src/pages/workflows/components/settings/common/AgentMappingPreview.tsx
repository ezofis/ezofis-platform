import { useLingui } from '@lingui/react/macro'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import {
  agentMappingEditorApi,
  type MappingPreviewRow,
  type PreviewStatus,
} from '@/api/v6/agentMappingEditor'
import Button from '@/components/base/button/Button'
import InputSelect from '@/components/base/inputs/InputSelect'
import type { AgentNodeSettings } from '../../../utils/agentNode'

const runLabel = (r: {
  outcome?: string | null
  startedAt?: string | null
}) => {
  const when = r.startedAt ? new Date(r.startedAt).toLocaleString() : ''
  return [r.outcome, when].filter(Boolean).join(' · ') || 'Run'
}

/** Dry run of the mapping on a past run: what each form field would receive. Nothing is written. */
export default function AgentMappingPreview({
  agent,
}: {
  agent: AgentNodeSettings
}) {
  const { t } = useLingui()
  const [runId, setRunId] = useState<string>('')
  const runs = useQuery({
    enabled: Boolean(agent.agentSlug),
    queryKey: ['agent-mapping-runs', agent.agentSlug],
    staleTime: 30_000,
    queryFn: () => agentMappingEditorApi.listRuns(agent.agentSlug),
  })
  const preview = useMutation({
    mutationFn: () => agentMappingEditorApi.preview(agent, runId),
  })
  const options = (runs.data || []).map((r) => ({
    id: r.id,
    name: runLabel(r),
  }))
  const statusText: Record<PreviewStatus, string> = {
    calculated: t`Calculated by the form`,
    kept_protected: t`Kept`,
    no_value: t`No value from the agent`,
    not_written: t`Not written`,
    unknown_control: t`Not on the form`,
    written: t`Would be written`,
  }
  return (
    <div className='space-y-2' data-testid='mapping-preview'>
      <div className='text-12 font-medium text-gray-12'>{t`Try it on a past run`}</div>
      <p className='text-11 text-gray-9'>
        {t`Shows what the form would receive. Nothing is written.`}
      </p>
      <div className='grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2'>
        <InputSelect
          options={options}
          rightSectionIcon='lucide:chevrons-up-down'
          value={options.find((o) => o.id === runId) ?? null}
          placeholder={
            runs.isLoading ? t`Loading runs...` : t`Choose a past run`
          }
          onChange={(v) => setRunId(String(v?.id ?? ''))}
        />
        <Button
          color='primary'
          disabled={!runId || !agent.form?.formId}
          icon='lucide:play'
          loading={preview.isPending}
          size='sm'
          variant='outline'
          onClick={() => preview.mutate()}
        >
          {t`Preview`}
        </Button>
      </div>
      {!runs.isLoading && options.length === 0 ? (
        <p className='text-11 text-gray-9'>{t`This agent has no finished runs yet.`}</p>
      ) : null}
      {preview.isError ? (
        <p className='text-12 text-red-10'>{t`Could not preview this run.`}</p>
      ) : null}
      {preview.data ? (
        <div className='space-y-1.5'>
          {preview.data.outputFromReview ? (
            <p className='text-11 text-orange-11'>
              {t`This run went to review. The preview uses the answer it was sent for review with.`}
            </p>
          ) : null}
          {preview.data.rows.map((row, i) => (
            <PreviewRow
              key={i}
              row={row}
              status={statusText[row.status] ?? row.status}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}

export function PreviewRow({
  row,
  status,
}: {
  row: MappingPreviewRow
  status: string
}) {
  const bad = row.status === 'not_written' || row.status === 'unknown_control'
  return (
    <div
      className='rounded-lg border border-gray-4 px-2.5 py-1.5'
      data-testid='preview-row'
    >
      <div className='flex items-baseline justify-between gap-2'>
        <span className='text-12 font-medium text-gray-12'>{row.label}</span>
        <span className={bad ? 'text-11 text-red-10' : 'text-11 text-gray-9'}>
          {status}
        </span>
      </div>
      {row.value ? (
        <div className='text-12 break-words text-gray-11'>{row.value}</div>
      ) : null}
      {row.rows && row.columns ? (
        <div className='mt-1 overflow-x-auto'>
          <table className='w-full text-left text-11'>
            <thead>
              <tr>
                {row.columns.map((c, k) => (
                  <th className='pr-3 font-medium text-gray-10' key={k}>
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {row.rows.map((cells, r) => (
                <tr key={r}>
                  {cells.map((c, k) => (
                    <td className='pr-3 text-gray-11' key={k}>
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {row.warning ? (
        <p className='text-11 text-orange-11'>{row.warning}</p>
      ) : null}
      {row.note ? <p className='text-11 text-gray-9'>{row.note}</p> : null}
    </div>
  )
}
