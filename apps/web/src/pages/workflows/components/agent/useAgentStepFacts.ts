import { useQuery } from '@tanstack/react-query'
import { useStore } from '@xyflow/react'
import { agentUseApi, agentUseKeys } from '@/api/v6/agentUse'
import useWorkflowStore from '../../stores/useWorkflowStore'

/**
 * Facts for the agent step's header and version card: the step before it on
 * the canvas, and how many other workflows run the same agent (null until
 * known, or when the where-used list can't be read).
 */
export default function useAgentStepFacts(nodeId: string, slug: string) {
  const workflowId = useWorkflowStore((s) => s.workflowId)
  const previousStep = useStore((state) => {
    const edge = state.edges.find((e) => e.target === nodeId)
    const source = edge ? state.nodeLookup.get(edge.source) : undefined
    return source ? String(source.data?.label || '') : ''
  })
  const used = useQuery({
    enabled: Boolean(slug),
    queryKey: agentUseKeys.whereUsed(slug),
    retry: false,
    staleTime: 60_000,
    queryFn: () => agentUseApi.whereUsed(slug),
  })
  const otherWorkflows = used.data
    ? new Set(
        used.data.steps
          .map((s) => s.workflowId)
          .filter((id) => id !== String(workflowId ?? '')),
      ).size
    : null
  return { otherWorkflows, previousStep }
}
