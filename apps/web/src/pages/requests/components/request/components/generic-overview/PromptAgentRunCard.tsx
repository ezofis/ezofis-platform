import type { InstanceAgentRun } from '@/api/v6/agentRuns'
import authUserStore from '@/stores/authUserStore'
import { isAdminRole } from '@/utils/sessionPermissions'
import AgentSummaryCard from '../agent-result/AgentSummaryCard'
import usePromptAgentRunAgain from './usePromptAgentRunAgain'

type RequestData = {
  activityId?: string
  processId?: number | string
  workflowId?: number | string
  workflowInstanceId?: number | string
}

const instanceIdOf = (request: RequestData) =>
  String(request.workflowInstanceId || request.processId || '')

/**
 * For a finished run whose request still waits on the step: it failed, or no route was set for its result. Only for
 * admins (the API checks this too).
 */
export const canRunPromptAgentAgain = (
  activityId: string,
  requestData: null | RequestData | undefined,
  runs?: Record<string, InstanceAgentRun>,
) =>
  ['failed', 'succeeded'].includes(runs?.[activityId]?.run?.status ?? '') &&
  String(requestData?.activityId || '') === activityId &&
  Boolean(requestData?.workflowId && instanceIdOf(requestData)) &&
  isAdminRole(authUserStore.getState().session?.role)

/** The ticket card of a Prompt agent step the request is stuck on, with its Run again button. */
export default function PromptAgentRunCard({
  block,
  label,
  requestData,
  run,
}: {
  block: { color?: string; icon?: string; id: string }
  label: string
  requestData: RequestData
  run?: InstanceAgentRun
}) {
  const instanceId = instanceIdOf(requestData)
  const runAgain = usePromptAgentRunAgain(
    String(requestData.workflowId),
    instanceId,
    block.id,
  )
  return (
    <AgentSummaryCard
      activityId={block.id}
      color={block.color}
      icon={block.icon}
      instanceId={instanceId}
      label={label}
      run={run}
      onRunAgain={runAgain}
    />
  )
}
