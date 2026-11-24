import { useQuery } from '@tanstack/react-query'
import { getAgentsModuleStatus } from '@/api/v6/agentLifecycle'
import useAgentBuilderStatus from '@/pages/requests/hooks/useAgentBuilderStatus'

/**
 * Whether the Agents module is on for this account. Needs the existing Agent
 * Builder switch AND `features.agents_module` from the server (hidden until
 * the server says so). Also tells which buttons the person may use.
 */
export const useAgentsModule = () => {
  const builder = useAgentBuilderStatus()
  const enabledByBuilder = Boolean(
    builder.status?.enabled && builder.status?.tenantAllowed,
  )
  const module = useQuery({
    enabled: enabledByBuilder,
    queryFn: getAgentsModuleStatus,
    queryKey: ['agents-module-status'],
    retry: false,
    staleTime: 5 * 60 * 1000,
  })
  return {
    can: builder.can,
    isLoading: builder.isLoading || (enabledByBuilder && module.isLoading),
    visible: enabledByBuilder && Boolean(module.data?.agentsModule),
  }
}

export default useAgentsModule
