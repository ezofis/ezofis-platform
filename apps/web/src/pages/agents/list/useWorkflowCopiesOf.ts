import { useQuery } from '@tanstack/react-query'
import { agentCopiesApi, type AgentCopy } from '@/api/v6/agentCopies'
import { workflowsApiV6 } from '@/api/v6/workflows'

export interface ListedCopy {
  copy: AgentCopy
  /** The workflow the copy belongs to, by name; '' when it could not be read. */
  workflowName: string
}

/**
 * The workflow copies of the agents shown on the list page, by the shared agent's slug. Copies are left out of the Agents list itself
 * (one per workflow would look like duplicates); the list shows them under their shared agent instead. An agent whose copies could
 * not be read simply shows none.
 */
export default function useWorkflowCopiesOf(slugs: string[]) {
  const key = [...slugs].sort()
  const copies = useQuery({
    enabled: key.length > 0,
    queryKey: ['agent-builder', 'copies-of-list', key],
    retry: false,
    staleTime: 30_000,
    queryFn: async () => {
      const found = await Promise.allSettled(
        key.map((slug) => agentCopiesApi.list(slug)),
      )
      return found.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
    },
  })
  const all = copies.data ?? []
  const names = useQuery({
    enabled: all.length > 0,
    queryKey: ['agent-copies-workflow-names'],
    staleTime: 60_000,
    queryFn: async () =>
      new Map(
        ((await workflowsApiV6.getWorkflows()).data?.items ?? []).map((w) => [
          String(w.id),
          w.name,
        ]),
      ),
  })
  const bySlug = new Map<string, ListedCopy[]>()
  for (const copy of all) {
    const row = {
      copy,
      workflowName: names.data?.get(copy.workflowId) ?? '',
    }
    bySlug.set(copy.baseSlug, [...(bySlug.get(copy.baseSlug) ?? []), row])
  }
  return bySlug
}
