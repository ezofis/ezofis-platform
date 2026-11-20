import type { Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import type { StatusMap } from '@/pages/requests/components/request/components/agent-result/agentResultModel'
import { agentBuilderApi } from '@/api/v6/agentBuilder'
import {
  type AgentRunEnvelope,
  getAgentVersionSummaryById,
} from '@/api/v6/agentRuns'
import Button from '@/components/base/button/Button'
import showToast from '@/components/base/toast/showToast'
import AgentResultView from '@/pages/requests/components/request/components/agent-result/AgentResultView'
import { useAgentBuilderStatus } from '../../../hooks/useAgentBuilder'
import useAgentNode from '../../agent/useAgentNode'
import SettingCard from './SettingCard'

const TERMINAL = new Set(['succeeded', 'failed', 'review', 'cancelled'])

/** Runs the selected agent on sample files. Never writes to a request. */
export default function AgentTestRun({ node }: { node: Node }) {
  const { t } = useLingui()
  const { agent, versionId } = useAgentNode(node)
  const status = useAgentBuilderStatus()
  const fileRef = useRef<HTMLInputElement>(null)
  const [files, setFiles] = useState<File[]>([])
  const [starting, setStarting] = useState(false)
  const [runId, setRunId] = useState<string | null>(null)

  const run = useQuery({
    enabled: Boolean(runId),
    queryKey: ['agent-builder', 'run', runId],
    queryFn: () => agentBuilderApi.getRun(runId!),
    refetchInterval: (q) => {
      const s = String(
        (q.state.data?.run as { status?: string } | undefined)?.status || '',
      )
      return TERMINAL.has(s) ? false : 1500
    },
  })

  const canRun =
    status.data?.features.testRun !== false &&
    status.data?.permissions.includes('create')

  const start = async () => {
    setStarting(true)
    try {
      const uploaded = files.length
        ? await agentBuilderApi.uploadTestFiles(files)
        : []
      const started = await agentBuilderApi.startTestRun({
        agentSlug: agent.agentSlug,
        overrides: {
          nodeNote: agent.inputs?.nodeNote || undefined,
          ocr: agent.inputs?.ocr === 'off' ? 'off' : undefined,
          validatorSeverity: agent.validatorOverrides,
        },
        source: {
          blobPaths: uploaded.map((f) => f.blobPath),
          kind: 'sample_files',
        },
        versionId,
      })
      setRunId(started.runId)
    } catch {
      showToast({
        message: t`The test run could not start.`,
        variant: 'error',
      })
    } finally {
      setStarting(false)
    }
  }

  if (!agent.agentSlug || !canRun) return null

  return (
    <SettingCard
      description={t`Runs the agent on sample files. Nothing is written to any request.`}
      icon='lucide:flask-conical'
      iconClassName='text-green-10'
      title={t`Test run`}
    >
      <input
        accept='.pdf,.eml,.msg,.txt,.docx,.xlsx,.csv,image/*'
        aria-label={t`Sample files`}
        className='block w-full text-12 text-gray-11 file:mr-2 file:rounded-lg file:border-0 file:bg-gray-3 file:px-3 file:py-1.5 file:text-12'
        ref={fileRef}
        type='file'
        multiple
        onChange={(e) => setFiles(Array.from(e.target.files || []))}
      />
      <Button
        color='primary'
        icon='lucide:play'
        loading={starting || (Boolean(runId) && run.isFetching && !run.data)}
        size='sm'
        variant='outline'
        onClick={start}
      >
        {t`Run test`}
      </Button>
      {run.data ? (
        <TestRunResult
          run={run.data.run as unknown as AgentRunEnvelope}
          versionId={versionId}
        />
      ) : null}
    </SettingCard>
  )
}

/** Read-only result of a test run, drawn by the same schema-driven view as the ticket tab. */
function TestRunResult({
  run,
  versionId,
}: {
  run: AgentRunEnvelope
  versionId?: string
}) {
  // A failure only costs the layout hints: the view infers a layout from the output.
  const summary = useQuery({
    enabled: Boolean(versionId),
    queryKey: ['agent-version-summary-raw', versionId],
    retry: false,
    staleTime: 10 * 60 * 1000,
    queryFn: () => getAgentVersionSummaryById(versionId as string),
  })
  const schema = summary.data?.output_schema as Parameters<
    typeof AgentResultView
  >[0]['schema']
  const statusMap = (summary.data?.display as { status_map?: StatusMap })
    ?.status_map
  return <AgentResultView run={run} schema={schema} statusMap={statusMap} />
}
