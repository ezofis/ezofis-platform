import { Icon } from '@iconify/react'
import { useLingui } from '@lingui/react/macro'
import { useState } from 'react'
import type { InstanceAgentRun } from '@/api/v6/agentRuns'
import Button from '@/components/base/button/Button'
import AiBrandIcon from '@/components/common/AiBrandIcon'
import useAgentBuilderStatus from '@/pages/requests/hooks/useAgentBuilderStatus'
import useAgentRerun from '@/pages/requests/hooks/useAgentRerun'
import useAgentRuns from '@/pages/requests/hooks/useAgentRuns'
import cn from '@/utils/cn'
import type { RerunDoc } from './rerunDocuments'
import AgentRerunDialog from './AgentRerunDialog'
import { isRunActive } from './agentResultModel'
import AgentRunDetailsDialog from './AgentRunDetailsDialog'

type Props = {
  /** The Agent node that writes the invoice result. */
  activityId: string
  attachments?: RerunDoc[]
  instanceId: string
  /** The request is on this node right now. */
  nodeIsCurrent: boolean
  nodeName: string
  viewOnly?: boolean
  workflowId: number | string
  /** The request is still being processed. */
  processing?: boolean
}

/** Why a run needs attention. A finished run says nothing here: AI Insights already explains the result. */
const runMessage = (run: InstanceAgentRun['run']) =>
  run.status === 'failed'
    ? run.error
    : run.status === 'review'
      ? run.review?.reason
      : ''

/**
 * The agent's run on the invoice screen: how it ended, its steps, and Re-run. Shown once the node has a run, or
 * while the request waits on the node.
 */
const ApAgentRunRow = ({
  activityId,
  attachments,
  instanceId,
  nodeIsCurrent,
  nodeName,
  processing,
  viewOnly,
  workflowId,
}: Props) => {
  const { t } = useLingui()
  const { can } = useAgentBuilderStatus()
  const { runsByActivity } = useAgentRuns(workflowId, instanceId, undefined, {
    expectActivityId: nodeIsCurrent ? activityId : undefined,
  })
  const rerun = useAgentRerun(workflowId, instanceId, activityId)
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [confirmOpen, setConfirmOpen] = useState(false)

  const run = runsByActivity[activityId]
  const env = run?.run
  // A request still on the node with no result (the run never started) keeps the row, so it can be run.
  if (!env && !rerun.running && !nodeIsCurrent) return null
  // Still being processed: "no result yet" and a Run button would mislead.
  if (!env && !rerun.running && processing) return null

  const running = rerun.running || isRunActive(env)
  const failed = !running && env?.status === 'failed'
  const review = !running && env?.status === 'review'
  const succeeded = !running && env?.status === 'succeeded'
  const title = running
    ? t`${nodeName} is running…`
    : failed
      ? t`${nodeName} failed`
      : review
        ? t`${nodeName} needs review`
        : succeeded
          ? t`${nodeName} succeeded`
          : env
            ? t`${nodeName} finished`
            : t`${nodeName} has no result yet`
  const message = running || !env ? '' : runMessage(env)
  const lines = run?.narrative ?? []

  return (
    <div
      data-testid='ap-agent-run-row'
      role='status'
      className={cn(
        'flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border px-3 py-2',
        failed
          ? 'border-red-3 bg-red-2'
          : review
            ? 'border-orange-3 bg-orange-2'
            : succeeded
              ? 'border-green-3 bg-green-2'
              : 'border-gray-3 bg-surface-primary',
      )}
    >
      {running ? (
        <Icon
          className='size-4 shrink-0 animate-spin text-gray-10'
          icon='lucide:loader-circle'
          aria-hidden
        />
      ) : failed || review ? (
        <Icon
          icon='lucide:circle-alert'
          aria-hidden
          className={cn(
            'size-4 shrink-0',
            failed ? 'text-red-11' : 'text-orange-11',
          )}
        />
      ) : succeeded ? (
        <Icon
          className='size-4 shrink-0 text-green-11'
          icon='lucide:circle-check'
          aria-hidden
        />
      ) : (
        <AiBrandIcon className='size-4 shrink-0' variant='outline-purple' />
      )}
      <div className='min-w-40 flex-1 text-12'>
        <p className='font-semibold text-gray-13'>{title}</p>
        {message ? (
          <p className='line-clamp-2 text-gray-11' title={String(message)}>
            {message}
          </p>
        ) : null}
      </div>
      <div className='ml-auto flex shrink-0 items-center gap-2'>
        {lines.length > 0 ? (
          <Button
            color='gray'
            icon='lucide:list-checks'
            label={t`View run`}
            size='sm'
            variant='outline'
            onClick={() => setDetailsOpen(true)}
          />
        ) : null}
        {can('edit') && !viewOnly ? (
          <Button
            color='gray'
            disabled={running}
            icon='lucide:refresh-cw'
            label={env ? t`Re-run` : t`Run`}
            loading={rerun.running}
            size='sm'
            variant='outline'
            onClick={() => setConfirmOpen(true)}
          />
        ) : null}
      </div>
      {env && lines.length > 0 ? (
        <AgentRunDetailsDialog
          env={env}
          lines={lines}
          nodeName={nodeName}
          opened={detailsOpen}
          onClose={() => setDetailsOpen(false)}
        />
      ) : null}
      <AgentRerunDialog
        attachments={attachments}
        firstRun={!env}
        lastRunAt={run?.createdAt}
        nodeIsCurrent={nodeIsCurrent}
        nodeName={nodeName}
        opened={confirmOpen}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={(confirmMove, docs) => {
          setConfirmOpen(false)
          rerun.start(confirmMove, docs)
        }}
      />
    </div>
  )
}

export default ApAgentRunRow
