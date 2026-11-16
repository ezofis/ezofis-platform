import { useQuery } from '@tanstack/react-query'
import { getAgentBuilderStatus } from '@/api/v6/agentRuns'

/** The caller's Agent Builder actions (view, edit, ...) for gating buttons. */
export const useAgentBuilderStatus = () => {
  const query = useQuery({
    queryFn: getAgentBuilderStatus,
    queryKey: ['agent-builder-status'],
    retry: false,
    staleTime: 5 * 60 * 1000,
  })
  const permissions = query.data?.permissions ?? []
  return {
    isLoading: query.isLoading,
    status: query.data,
    can: (action: string) => permissions.includes(action),
  }
}

export default useAgentBuilderStatus
