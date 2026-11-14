import { useQuery } from '@tanstack/react-query'
import { agentBuilderApi, isAgentNodeAvailable } from '@/api/v6/agentBuilder'

const STALE = 60_000

export const agentBuilderKeys = {
  agents: ['agent-builder', 'agents'] as const,
  status: ['agent-builder', 'status'] as const,
  summary: (versionId: string) =>
    ['agent-builder', 'summary', versionId] as const,
  versions: (slug: string) => ['agent-builder', 'versions', slug] as const,
}

/** Flag + tenant + permission check; the Agent node is hidden when false. */
export const useAgentBuilderStatus = () =>
  useQuery({
    queryKey: agentBuilderKeys.status,
    retry: false,
    staleTime: STALE,
    queryFn: () => agentBuilderApi.getStatus(),
  })

export const useAgentNodeAvailable = () => {
  const { data } = useAgentBuilderStatus()
  return isAgentNodeAvailable(data)
}

export const usePublishedAgents = (enabled = true) =>
  useQuery({
    enabled,
    queryKey: agentBuilderKeys.agents,
    staleTime: STALE,
    queryFn: () => agentBuilderApi.listAgents(),
  })

export const useAgentVersions = (slug: string) =>
  useQuery({
    enabled: Boolean(slug),
    queryKey: agentBuilderKeys.versions(slug),
    staleTime: STALE,
    queryFn: () => agentBuilderApi.listVersions(slug),
  })

export const useAgentVersionSummary = (versionId?: string | null) =>
  useQuery({
    enabled: Boolean(versionId),
    queryKey: agentBuilderKeys.summary(versionId || ''),
    staleTime: STALE,
    queryFn: () => agentBuilderApi.getVersionSummary(versionId!),
  })
