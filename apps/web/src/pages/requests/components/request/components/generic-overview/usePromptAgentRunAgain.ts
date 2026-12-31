import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { runPromptAgentAgain } from '@/api/v6/promptAgentPrompts'
import showToast from '@/components/base/toast/showToast'
import { latestRun, waitForRerun } from '@/pages/requests/hooks/rerunWait'
import { agentRerunKey } from '@/pages/requests/hooks/useAgentRerun'

/** Runs a Prompt agent step again and waits for its new result; the card shows "Re-running" meanwhile. */
const usePromptAgentRunAgain = (
  workflowId: string,
  instanceId: string,
  activityId: string,
) => {
  const { t } = useLingui()
  const queryClient = useQueryClient()
  const { mutate } = useMutation({
    mutationKey: agentRerunKey(instanceId, activityId),
    mutationFn: async () => {
      const before = await latestRun(workflowId, instanceId, activityId)
      await runPromptAgentAgain(workflowId, instanceId)
      const result = await waitForRerun(
        workflowId,
        instanceId,
        activityId,
        before,
      )
      if (!result)
        throw new Error(
          t`The agent has not finished yet. Reload this page later to see the result.`,
        )
      return result
    },
    onError: (error: Error) =>
      showToast({ message: error.message, variant: 'error' }),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: ['agent-runs'] })
      await queryClient.invalidateQueries({ queryKey: ['request-detail'] })
    },
    onSuccess: ({ status }) =>
      showToast(
        status === 'failed'
          ? { message: t`The Prompt agent failed again.`, variant: 'error' }
          : { message: t`The Prompt agent has finished.`, variant: 'success' },
      ),
  })
  return () => mutate()
}

export default usePromptAgentRunAgain
