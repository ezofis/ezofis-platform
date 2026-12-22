import { useQueryClient } from '@tanstack/react-query'
import { agentEvaluationKeys } from '@/api/v6/agentEvaluation'
import { readinessKey } from '@/api/v6/agentReadiness'
import { agentDraftKey } from '@/pages/workflows/hooks/useAgentDraftEditor'

/** Loads the agent again after a tab saved it by itself: the header says whether changes wait to be published. */
export function useRefreshAgent(slug: string) {
  const client = useQueryClient()
  return () => {
    for (const queryKey of [
      ['agents-overview'],
      agentDraftKey(slug),
      readinessKey(slug),
      agentEvaluationKeys.all(slug),
    ])
      void client.invalidateQueries({ queryKey })
  }
}
