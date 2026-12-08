import {
  type AgentRerunResponse,
  getInstanceAgentRuns,
  type InstanceAgentRun,
} from '@/api/v6/agentRuns'

export const RERUN_POLL_MS = 10_000
/** Longer than the API waits for a re-run (15 minutes). */
export const RERUN_LIMIT_MS = 17 * 60_000

/** The node's saved run on this request; null when it has none. */
export const latestRun = async (
  workflowId: number | string,
  instanceId: number | string,
  activityId: string,
): Promise<InstanceAgentRun | null> => {
  const runs = await getInstanceAgentRuns(workflowId, instanceId, activityId, {
    skipCancellation: true,
  })
  return runs.filter((r) => r.activityId === activityId).at(-1) ?? null
}

/**
 * Waits for the run that replaces `before`, for a re-run whose own call was cut off. The saved time is compared, not the run id, because
 * only administrators receive run ids. Null when nothing new arrives in time.
 */
export const waitForRerun = async (
  workflowId: number | string,
  instanceId: number | string,
  activityId: string,
  before: InstanceAgentRun | null,
  pollMs = RERUN_POLL_MS,
  limitMs = RERUN_LIMIT_MS,
): Promise<AgentRerunResponse | null> => {
  const until = Date.now() + limitMs
  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, pollMs))
    const now = await latestRun(workflowId, instanceId, activityId).catch(
      () => null,
    )
    if (!now || now.createdAt === before?.createdAt) continue
    const { error, outcome, run_id, status } = now.run
    if (status === 'queued' || status === 'running') continue
    return {
      attempt: now.attempt,
      moved: false,
      outcome,
      run: { error },
      runId: run_id ?? '',
      status,
    }
  }
  return null
}
