import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import {
  type AgentVersionSummary,
  getAgentRunRecord,
  type InstanceAgentRun,
  rerunAgent,
} from '@/api/v6/agentRuns'
import Button from '@/components/base/button/Button'
import Modal from '@/components/base/Modal'
import showToast from '@/components/base/toast/showToast'
import useAgentBuilderStatus from '@/pages/requests/hooks/useAgentBuilderStatus'
import useAgentVersionSummary from '@/pages/requests/hooks/useAgentVersionSummary'
import AgentRerunDialog from './AgentRerunDialog'
import {
  buildSections,
  countAttention,
  isRunActive,
  rerunToast,
  type StatusMap,
} from './agentResultModel'
import AgentResultView from './AgentResultView'
import AgentRunCard from './AgentRunCard'

type Props = {
  activityId: string
  instanceId: number | string
  isLoading?: boolean
  /** The ticket is on this node right now. */
  nodeIsCurrent: boolean
  nodeName: string
  run?: InstanceAgentRun
  viewOnly?: boolean
  workflowId: number | string
  /** Switches the ticket to its form tab (editable tables are edited there). */
  onOpenForm?: () => void
}

const RunDetailsModal = ({
  opened,
  runId,
  onClose,
}: {
  opened: boolean
  runId: string
  onClose: () => void
}) => {
  const { t } = useLingui()
  const q = useQuery({
    enabled: opened,
    queryKey: ['agent-run-record', runId],
    retry: false,
    queryFn: () => getAgentRunRecord(runId),
  })
  return (
    <Modal opened={opened} width={720} onClose={onClose}>
      <div className='p-5'>
        <div className='flex items-center justify-between gap-2'>
          <h3 className='text-15 font-semibold text-gray-13'>{t`Run details`}</h3>
          <Button
            color='gray'
            label={t`Close`}
            size='sm'
            variant='outline'
            onClick={onClose}
          />
        </div>
        <div className='mt-3 max-h-[60vh] overflow-auto rounded-lg border border-gray-4 bg-gray-2 p-3'>
          {q.isLoading ? (
            <p className='text-13 text-gray-10' role='status'>{t`Loading…`}</p>
          ) : q.isError ? (
            <p className='text-13 text-red-11' role='alert'>
              {t`The run record could not be loaded.`}
            </p>
          ) : (
            <pre className='font-mono text-12 break-words whitespace-pre-wrap text-gray-12'>
              {JSON.stringify(q.data, null, 2)}
            </pre>
          )}
        </div>
      </div>
    </Modal>
  )
}

/** Body of one generic Agent node's tab on the ticket. */
const AgentNodeTab = ({
  activityId,
  instanceId,
  isLoading,
  nodeIsCurrent,
  nodeName,
  run,
  viewOnly,
  workflowId,
  onOpenForm,
}: Props) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const { can } = useAgentBuilderStatus()
  const env = run?.run
  const summaryQuery = useAgentVersionSummary(
    env?.agent,
    env?.agent_version,
    run?.versionId,
  )
  const summary = summaryQuery.data as AgentVersionSummary | null | undefined
  const schema = summary?.output_schema as Parameters<typeof buildSections>[0]
  const statusMap = (summary?.display as { status_map?: StatusMap } | undefined)
    ?.status_map
  const sections = useMemo(
    () => buildSections(schema, env?.output),
    [schema, env?.output],
  )
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [rerunning, setRerunning] = useState(false)
  const canEdit = can('edit') && !viewOnly

  const onConfirm = async (confirmMove: boolean) => {
    setRerunning(true)
    const { data, error } = await rerunAgent(workflowId, instanceId, {
      activityId,
      confirmMove,
    })
    setRerunning(false)
    if (error || !data) {
      showToast({
        message: error || t`The agent could not be re-run.`,
        variant: 'error',
      })
      return
    }
    setConfirmOpen(false)
    // The call answers 200 even when the new run failed or went to review: tell the person what actually happened.
    const outcome = rerunToast(data)
    const detail = outcome.detail ?? ''
    showToast({
      message:
        outcome.kind === 'failed'
          ? t`The re-run failed. ${detail}`
          : outcome.kind === 'review'
            ? t`The re-run needs a person to review it. ${detail}`
            : t`A new result is being created.`,
      variant: outcome.variant,
    })
    // The new run (and any form values it fills) arrive through these.
    await queryClient.invalidateQueries({ queryKey: ['agent-runs'] })
    await queryClient.invalidateQueries({ queryKey: ['request-detail'] })
  }

  if (isLoading && !env) {
    return (
      <p className='p-4 text-13 text-gray-10' role='status'>
        {t`Loading the agent result…`}
      </p>
    )
  }

  if (!env) {
    return (
      <div
        className='flex items-center gap-2 p-4 text-13 text-gray-11'
        role='status'
      >
        {nodeIsCurrent ? (
          <>
            <Icon
              className='size-4 animate-spin'
              icon='lucide:loader-circle'
              aria-hidden
            />
            {t`${nodeName} is starting. The result appears here when it is ready.`}
          </>
        ) : (
          t`${nodeName} has not produced a result for this request.`
        )}
      </div>
    )
  }

  return (
    <div className='flex flex-col gap-3 p-1'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h2 className='text-15 font-semibold text-gray-13'>{nodeName}</h2>
        {canEdit ? (
          <Button
            color='gray'
            disabled={isRunActive(env)}
            icon='lucide:refresh-cw'
            label={t`Re-run`}
            size='sm'
            variant='outline'
            onClick={() => setConfirmOpen(true)}
          />
        ) : null}
      </div>
      <AgentRunCard
        attempt={run?.attempt}
        attention={countAttention(env, sections)}
        run={env}
        statusMap={statusMap}
        onOpenTrace={can('view') ? () => setDetailsOpen(true) : undefined}
      />
      <AgentResultView
        run={env}
        schema={schema}
        statusMap={statusMap}
        onOpenForm={onOpenForm}
      />
      <AgentRerunDialog
        isRunning={rerunning}
        nodeIsCurrent={nodeIsCurrent}
        nodeName={nodeName}
        opened={confirmOpen}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={onConfirm}
      />
      <RunDetailsModal
        opened={detailsOpen}
        runId={env.run_id}
        onClose={() => setDetailsOpen(false)}
      />
    </div>
  )
}

export default AgentNodeTab
