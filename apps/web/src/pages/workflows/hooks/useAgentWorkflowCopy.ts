import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { agentCopiesApi, type AgentCopy } from '@/api/v6/agentCopies'
import { looksLikeCopySlug } from '../utils/agentCopyModel'
import { agentBuilderKeys } from './useAgentBuilder'
import { agentDraftKey, agentHistoryKey } from './useAgentDraftEditor'

export const agentCopyKey = (slug: string) =>
  ['agent-builder', 'copy', slug] as const

/**
 * The workflow's own copy of the agent a step runs, when the step runs one. `copy` is null for a shared agent. The changes of a copy are
 * written with the ordinary editors (they follow the step's agent slug), so this hook only makes, updates, promotes and retires copies.
 */
export default function useAgentWorkflowCopy(agentSlug: string) {
  const client = useQueryClient()
  const query = useQuery<AgentCopy | null>({
    enabled: Boolean(agentSlug) && looksLikeCopySlug(agentSlug),
    queryKey: agentCopyKey(agentSlug),
    retry: false,
    staleTime: 30_000,
    queryFn: () => agentCopiesApi.get(agentSlug),
  })

  const refresh = (slug: string) => {
    void client.invalidateQueries({ queryKey: agentCopyKey(slug) })
    void client.invalidateQueries({ queryKey: agentDraftKey(slug) })
    void client.invalidateQueries({ queryKey: agentHistoryKey(slug) })
    void client.invalidateQueries({ queryKey: agentBuilderKeys.versions(slug) })
  }

  const make = useMutation({
    mutationFn: (v: { baseSlug: string; workflowId: string }) =>
      agentCopiesApi.create(v.baseSlug, v.workflowId),
  })
  const update = useMutation({
    mutationFn: (copySlug: string) => agentCopiesApi.updateFromShared(copySlug),
    onSuccess: (copy) => refresh(copy.copySlug),
  })
  const promote = useMutation({
    mutationFn: (copySlug: string) => agentCopiesApi.promote(copySlug),
    onSuccess: (copy) => {
      refresh(copy.copySlug)
      refresh(copy.baseSlug)
    },
  })
  const retire = useMutation({
    mutationFn: (copySlug: string) => agentCopiesApi.archive(copySlug),
    onSuccess: (copy) => refresh(copy.copySlug),
  })

  return {
    copy: query.data ?? null,
    isLoading: query.isLoading,
    make,
    promote,
    retire,
    update,
  }
}
