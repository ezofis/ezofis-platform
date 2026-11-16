import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'

/**
 * Keeps an open ticket's page and the lists in step with the ticket. When the step the ticket is on changes (an Agent step finished and
 * moved it on, a person moved it) the agent-runs of the ticket are fetched again once (polling stops with the step, so without this the
 * tab list and the node cards show the state from before the move) and the request lists are refreshed (the ticket changes tab and
 * status, e.g. Sent to Qualified, and the list the person comes back to must not show the old picture).
 */
const useRefreshOnStepChange = (
  step:
    | { activityId?: unknown; stage?: unknown; status?: unknown }
    | null
    | undefined,
) => {
  const queryClient = useQueryClient()
  const key = `${String(step?.activityId ?? '')}|${String(step?.stage ?? '')}|${String(step?.status ?? '')}`
  const previous = useRef(key)
  useEffect(() => {
    if (previous.current === key) return
    previous.current = key
    void queryClient.invalidateQueries({ queryKey: ['agent-runs'] })
    void queryClient.invalidateQueries({ queryKey: ['inbox'] })
  }, [key, queryClient])
}

export default useRefreshOnStepChange
