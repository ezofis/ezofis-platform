import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'react'
import { getInstanceAgentRuns, type InstanceAgentRun } from '@/api/v6/agentRuns'
import {
  isRunActive,
  latestRunByActivity,
} from '../components/request/components/agent-result/agentResultModel'

const POLL_MS = 4000
// Stop waiting for a run that never shows up (job not enqueued, flag off).
const MAX_EMPTY_POLLS = 45

type Options = {
  enabled?: boolean
  /** Poll even when there is no run yet: the ticket sits on an AGENT step. */
  expectRun?: boolean
  /**
   * The Agent node the ticket is on right now. Polls (for a limited time) until a run of THAT node is in the list, also when runs of
   * earlier nodes are already there: after Document Preparation finishes the list is not empty, but Qualify's run is still to come.
   */
  expectActivityId?: string | null
}

/** Whether a run of the node the ticket waits on is missing from the list (so the list is about to change). */
export const awaitsNodeRun = (
  data: InstanceAgentRun[] | undefined,
  expectRun: boolean,
  expectActivityId?: string | null,
) => {
  if (expectActivityId)
    return !data?.some((r) => String(r.activityId) === String(expectActivityId))
  return expectRun && (!data || data.length === 0)
}

/**
 * Run records of a ticket's generic Agent nodes (newest attempt per node),
 * from GET /api/workflows/{wf}/instances/{inst}/agent-runs. Pass `activityId`
 * to read one node. Polls while a run is queued/running, and for a limited
 * time while a run is expected but not there yet.
 */
export const useAgentRuns = (
  workflowId: number | string | null | undefined,
  instanceId: number | string | null | undefined,
  activityId?: string | null,
  { enabled = true, expectActivityId, expectRun = false }: Options = {},
) => {
  const query = useQuery({
    enabled: enabled && !!workflowId && !!instanceId,
    queryKey: ['agent-runs', workflowId, instanceId, activityId || 'all'],
    staleTime: 2000,
    queryFn: () =>
      getInstanceAgentRuns(
        workflowId as string | number,
        instanceId as string | number,
        activityId || undefined,
      ),
    refetchInterval: (q) => {
      const data = q.state.data as InstanceAgentRun[] | undefined
      if (data?.some((r) => isRunActive(r.run))) return POLL_MS
      if (awaitsNodeRun(data, expectRun, expectActivityId))
        return q.state.dataUpdateCount < MAX_EMPTY_POLLS ? POLL_MS : false
      return false
    },
  })

  const runs = useMemo(() => query.data ?? [], [query.data])
  const byActivity = useMemo(() => latestRunByActivity(runs), [runs])
  return {
    error: query.error as Error | null,
    isLoading: query.isLoading,
    isRunning: runs.some((r) => isRunActive(r.run)),
    refetch: query.refetch,
    runs,
    runsByActivity: byActivity,
  }
}

export default useAgentRuns
