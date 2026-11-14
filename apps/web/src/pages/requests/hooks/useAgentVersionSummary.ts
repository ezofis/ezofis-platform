import { useQuery } from '@tanstack/react-query'
import { getAgentVersionSummary } from '@/api/v6/agentRuns'

/**
 * Output schema (with x-display hints) of the agent version a run used. A
 * failure is not fatal: the result view falls back to the run's own output
 * shape, so this only improves the layout.
 */
export const useAgentVersionSummary = (
  slug: string | null | undefined,
  versionNumber: number | null | undefined,
) =>
  useQuery({
    enabled: !!slug && versionNumber != null,
    queryKey: ['agent-version-summary', slug, versionNumber],
    retry: false,
    // A published version never changes.
    staleTime: 10 * 60 * 1000,
    queryFn: () =>
      getAgentVersionSummary(slug as string, versionNumber as number),
  })

export default useAgentVersionSummary
