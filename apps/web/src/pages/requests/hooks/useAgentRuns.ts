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
  { enabled = true, expectRun = false }: Options = {},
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
      if (expectRun && (!data || data.length === 0))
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
