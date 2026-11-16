import { useQuery } from '@tanstack/react-query'
import { type AgentLiveRun, getAgentRunLive } from '@/api/v6/agentRuns'

/** Poll while a run is running. The step list changes every few seconds; the page is not hammered. */
export const LIVE_POLL_MS = 2500
/** After this many answers without a running run, stop asking (the job was never queued, the run already finished). */
export const MAX_IDLE_POLLS = 40

/** The next poll delay: fast while a run is running, a few more tries while none is (it may just be about to start), then none. */
export const liveRefetchInterval = (
  data: AgentLiveRun | null | undefined,
  updateCount: number,
): number | false => {
  if (data) return LIVE_POLL_MS
  return updateCount < MAX_IDLE_POLLS ? LIVE_POLL_MS * 2 : false
}

/**
 * Progress of the running run of one Agent node, from GET /Workflows/{wf}/instances/{inst}/agent-runs/live. Polls every 2.5 s ONLY while
 * `enabled` (the node is running or about to run) and the tab is visible; nothing is requested otherwise. A failing request (old API, the
 * feature off, a flaky call) just means no live list: the caller falls back to its static text, never an error.
 */
const useAgentLive = (
  workflowId: number | string | null | undefined,
  instanceId: number | string | null | undefined,
  activityId: string | null | undefined,
  enabled: boolean,
) => {
  const query = useQuery({
    enabled: enabled && !!workflowId && !!instanceId && !!activityId,
    queryKey: ['agent-run-live', workflowId, instanceId, activityId],
    retry: false,
    staleTime: 0,
    queryFn: () =>
      getAgentRunLive(
        workflowId as number | string,
        instanceId as number | string,
        activityId as string,
      ),
    refetchInterval: (q) =>
      liveRefetchInterval(
        q.state.data as AgentLiveRun | null | undefined,
        q.state.dataUpdateCount,
      ),
  })
  return { live: enabled && !query.isError ? (query.data ?? null) : null }
}

export default useAgentLive
