import { useLingui } from '@lingui/react/macro'
import {
  useIsMutating,
  useMutation,
  useMutationState,
  useQueryClient,
} from '@tanstack/react-query'
import { useCallback } from 'react'
import { type AgentRerunResponse, rerunAgent } from '@/api/v6/agentRuns'
import showToast from '@/components/base/toast/showToast'
import { rerunToast } from '../components/request/components/agent-result/agentResultModel'
import { latestRun, waitForRerun } from './rerunWait'

export const agentRerunKey = (
  instanceId: number | string | null | undefined,
  activityId: string | null | undefined,
) => ['agent-rerun', String(instanceId ?? ''), String(activityId ?? '')]

/** What the last re-run of this node ended with, for the inline banner (null while none finished or one is running). */
export type AgentRerunOutcome = {
  detail?: string
  kind: 'error' | 'failed' | 'review'
  submittedAt: number
}

type Input = {
  confirmMove: boolean
  docs?: { excludeDocIds: string[]; newDocIds: string[] }
}

/** True while a re-run of this node is in flight anywhere in the page (cards, tab, other components); large documents take minutes. */
export const useAgentRerunRunning = (
  instanceId: number | string | null | undefined,
  activityId: string | null | undefined,
) =>
  useIsMutating({
    mutationKey: agentRerunKey(instanceId, activityId),
  }) > 0

/**
 * Re-run of one Agent node as a background mutation. The confirmation dialog closes at once; progress is shown in the node's card and tab
 * through `running`. The mutation lives in the query cache, so it keeps going when the person opens another tab or ticket, its toast and
 * refresh still happen, and coming back finds the state again (or, once the mutation is gone, the normal agent-runs polling).
 */
const useAgentRerun = (
  workflowId: number | string,
  instanceId: number | string,
  activityId: string,
) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const mutationKey = agentRerunKey(instanceId, activityId)
  const running = useAgentRerunRunning(instanceId, activityId)

  const mutation = useMutation<AgentRerunResponse, Error, Input>({
    mutationKey,
    mutationFn: async ({ confirmMove, docs }) => {
      // Read alongside the call, to tell the new run apart if the call is cut off. Undefined when it cannot be read.
      const before = latestRun(workflowId, instanceId, activityId).catch(
        () => undefined,
      )
      const { data, error, stillRunning } = await rerunAgent(
        workflowId,
        instanceId,
        {
          activityId,
          confirmMove,
          excludeDocIds: docs?.excludeDocIds,
          newDocIds: docs?.newDocIds,
        },
      )
      const earlier = stillRunning ? await before : undefined
      if (earlier !== undefined) {
        const late = await waitForRerun(
          workflowId,
          instanceId,
          activityId,
          earlier,
        )
        if (late) return late
        throw new Error(
          t`The agent has not finished yet. Reload this page later to see the result.`,
        )
      }
      if (error || !data)
        throw new Error(error || t`The agent could not be re-run.`)
      return data
    },
    onError: (error) => {
      showToast({ message: error.message, variant: 'error' })
    },
    onSettled: async () => {
      // The new run (and any form values it fills) arrive through these, also after a failure (a failed run is a result too).
      await queryClient.invalidateQueries({ queryKey: ['agent-runs'] })
      await queryClient.invalidateQueries({ queryKey: ['request-detail'] })
    },
    onSuccess: (data) => {
      // The call answers 200 even when the new run failed or went to review: say what actually happened.
      const outcome = rerunToast(data)
      const detail = outcome.detail ?? ''
      showToast({
        message:
          outcome.kind === 'failed'
            ? t`The re-run failed. ${detail}`
            : outcome.kind === 'review'
              ? t`The re-run needs a person to review it. ${detail}`
              : t`The agent has finished. The new result is shown.`,
        variant: outcome.variant,
      })
    },
  })

  // The latest finished re-run of this node, read from the cache so it is still there after the tab was left and reopened.
  const last = useMutationState({
    filters: { mutationKey },
    select: (m) => ({
      data: m.state.data as AgentRerunResponse | undefined,
      error: m.state.error as Error | null,
      status: m.state.status,
      submittedAt: m.state.submittedAt,
    }),
  })
    .filter((m) => m.status === 'success' || m.status === 'error')
    .sort((a, b) => b.submittedAt - a.submittedAt)[0]

  let outcome: AgentRerunOutcome | null = null
  if (!running && last) {
    if (last.status === 'error')
      outcome = {
        detail: last.error?.message,
        kind: 'error',
        submittedAt: last.submittedAt,
      }
    else if (last.data) {
      const toast = rerunToast(last.data)
      if (toast.kind !== 'started')
        outcome = {
          detail: toast.detail,
          kind: toast.kind,
          submittedAt: last.submittedAt,
        }
    }
  }

  /** Starts the re-run unless one is already running for this node (double-click / second tab protection). */
  const start = useCallback(
    (
      confirmMove: boolean,
      docs?: { excludeDocIds: string[]; newDocIds: string[] },
    ) => {
      if (running) return
      mutation.mutate({ confirmMove, docs })
    },
    [mutation, running],
  )

  return { outcome, running, start }
}

export default useAgentRerun
