import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import {
  type RetentionAiDraftRequest,
  retentionApi,
  type RetentionPolicy,
  type RetentionPolicyInput,
} from '@/api/v6/folder/retention'
import { DEFAULT_PAGE_SIZE } from '@/components/base/pagination/constants'

export const retentionKeys = {
  all: ['retention'] as const,
  approvals: (repositoryId: string) =>
    [...retentionKeys.folder(repositoryId), 'approvals'] as const,
  audit: (repositoryId: string, page: number) =>
    [...retentionKeys.folder(repositoryId), 'audit', page] as const,
  folder: (repositoryId: string) =>
    [...retentionKeys.all, repositoryId] as const,
  item: (repositoryId: string, itemId: string) =>
    [...retentionKeys.folder(repositoryId), 'item', itemId] as const,
  policies: (repositoryId: string) =>
    [...retentionKeys.folder(repositoryId), 'policies'] as const,
  preview: (repositoryId: string, draft: string) =>
    [...retentionKeys.folder(repositoryId), 'preview', draft] as const,
  runs: (repositoryId: string) =>
    [...retentionKeys.folder(repositoryId), 'runs'] as const,
  sources: (repositoryId: string) =>
    [...retentionKeys.folder(repositoryId), 'sources'] as const,
  stored: (repositoryId: string) =>
    [...retentionKeys.folder(repositoryId), 'stored'] as const,
}

export const useRetentionPolicies = (repositoryId: string) =>
  useQuery({
    enabled: Boolean(repositoryId),
    queryKey: retentionKeys.policies(repositoryId),
    queryFn: () => retentionApi.listPolicies(repositoryId),
  })

export const useRetentionSources = (repositoryId: string) =>
  useQuery({
    enabled: Boolean(repositoryId),
    queryKey: retentionKeys.sources(repositoryId),
    staleTime: 60_000,
    queryFn: () => retentionApi.sources(repositoryId),
  })

/**
 * Preview of what the next run would do. With `draft`, only the documents that draft would claim
 * (evaluated in its place among the saved policies); without, the whole folder.
 */
export const useRetentionPreview = (
  repositoryId: string,
  options: {
    draft?: null | RetentionPolicyInput
    enabled?: boolean
    policyId?: null | string
  } = {},
) => {
  const { draft = null, enabled = true, policyId = null } = options
  return useQuery({
    enabled: Boolean(repositoryId) && enabled,
    placeholderData: keepPreviousData,
    queryKey: retentionKeys.preview(
      repositoryId,
      JSON.stringify({ draft, policyId }),
    ),
    retry: false,
    queryFn: () =>
      retentionApi.preview(repositoryId, {
        limit: 100,
        policy: draft ?? undefined,
        policyId: policyId ?? undefined,
      }),
  })
}

/** Type-ahead values for a condition field; `search` should already be debounced by the caller. */
export const useRetentionValues = (
  repositoryId: string,
  field: string,
  search: string,
  enabled: boolean,
) =>
  useQuery({
    enabled: Boolean(repositoryId && field) && enabled,
    placeholderData: keepPreviousData,
    queryKey: [
      ...retentionKeys.folder(repositoryId),
      'values',
      field,
      search.trim().toLowerCase(),
    ],
    staleTime: 30_000,
    queryFn: () => retentionApi.values(repositoryId, field, search),
  })

export const useRetentionItemState = (
  repositoryId: string,
  itemId: string,
  enabled = true,
) =>
  useQuery({
    enabled: Boolean(repositoryId && itemId) && enabled,
    queryKey: retentionKeys.item(repositoryId, itemId),
    retry: false,
    queryFn: () => retentionApi.itemState(repositoryId, itemId),
  })

/** Details of one document for the preview panel (also archived or binned ones). */
export const useRetentionItemDetails = (
  repositoryId: string,
  itemId: null | string,
) =>
  useQuery({
    enabled: Boolean(repositoryId && itemId),
    queryKey: [...retentionKeys.folder(repositoryId), 'details', itemId],
    retry: false,
    queryFn: () => retentionApi.itemDetails(repositoryId, itemId!),
  })

/** The document's file for the preview panel; only fetched when the document has one. */
export const useRetentionItemFile = (
  repositoryId: string,
  itemId: null | string,
  enabled: boolean,
) =>
  useQuery({
    enabled: Boolean(repositoryId && itemId) && enabled,
    gcTime: 60_000,
    queryKey: [...retentionKeys.folder(repositoryId), 'file', itemId],
    retry: false,
    queryFn: () => retentionApi.itemFile(repositoryId, itemId!),
  })

export const useRetentionApprovals = (repositoryId: string) =>
  useQuery({
    enabled: Boolean(repositoryId),
    queryKey: retentionKeys.approvals(repositoryId),
    queryFn: () => retentionApi.listApprovals(repositoryId),
  })

export const useRetentionStoredItems = (repositoryId: string) =>
  useQuery({
    enabled: Boolean(repositoryId),
    queryKey: retentionKeys.stored(repositoryId),
    queryFn: () => retentionApi.hiddenAndBin(repositoryId),
  })

export const useRetentionAudit = (repositoryId: string, page: number) =>
  useQuery({
    enabled: Boolean(repositoryId),
    placeholderData: keepPreviousData,
    queryKey: retentionKeys.audit(repositoryId, page),
    queryFn: () => retentionApi.audit(repositoryId, page, DEFAULT_PAGE_SIZE),
  })

export const useRetentionRuns = (repositoryId: string) =>
  useQuery({
    enabled: Boolean(repositoryId),
    queryKey: retentionKeys.runs(repositoryId),
    queryFn: () => retentionApi.runs(repositoryId),
  })

/** Every write can change policies, matches, the queue, the bin and the history: refresh the folder. */
const useInvalidateFolder = (repositoryId: string) => {
  const queryClient = useQueryClient()
  return () =>
    queryClient.invalidateQueries({
      queryKey: retentionKeys.folder(repositoryId),
    })
}

export const useSaveRetentionPolicy = (repositoryId: string) => {
  const invalidate = useInvalidateFolder(repositoryId)
  return useMutation({
    mutationFn: ({
      input,
      policyId,
    }: {
      input: RetentionPolicyInput
      policyId?: null | string
    }) =>
      policyId
        ? retentionApi.updatePolicy(repositoryId, policyId, input)
        : retentionApi.createPolicy(repositoryId, input),
    onSuccess: invalidate,
  })
}

export const useDeleteRetentionPolicy = (repositoryId: string) => {
  const invalidate = useInvalidateFolder(repositoryId)
  return useMutation({
    mutationFn: (policyId: string) =>
      retentionApi.deletePolicy(repositoryId, policyId),
    onSuccess: invalidate,
  })
}

export const useToggleRetentionPolicy = (repositoryId: string) => {
  const queryClient = useQueryClient()
  const invalidate = useInvalidateFolder(repositoryId)
  return useMutation<
    RetentionPolicy,
    unknown,
    { isEnabled: boolean; policyId: string },
    { previous?: RetentionPolicy[] }
  >({
    mutationFn: ({ isEnabled, policyId }) =>
      retentionApi.setEnabled(repositoryId, policyId, isEnabled),
    onError: (_error, _vars, context) => {
      if (context?.previous)
        queryClient.setQueryData(
          retentionKeys.policies(repositoryId),
          context.previous,
        )
    },
    // Flip the switch in the list at once (no reload flash); the server's answer confirms it.
    onMutate: ({ isEnabled, policyId }) => {
      const key = retentionKeys.policies(repositoryId)
      const previous = queryClient.getQueryData<RetentionPolicy[]>(key)
      if (previous)
        queryClient.setQueryData(
          key,
          previous.map((p) => (p.id === policyId ? { ...p, isEnabled } : p)),
        )
      return { previous }
    },
    onSettled: invalidate,
  })
}

export const useReorderRetentionPolicies = (repositoryId: string) => {
  const queryClient = useQueryClient()
  const invalidate = useInvalidateFolder(repositoryId)
  return useMutation<
    RetentionPolicy[],
    unknown,
    string[],
    { previous?: RetentionPolicy[] }
  >({
    mutationFn: (policyIds: string[]) =>
      retentionApi.reorder(repositoryId, policyIds),
    onError: (_error, _ids, context) => {
      if (context?.previous)
        queryClient.setQueryData(
          retentionKeys.policies(repositoryId),
          context.previous,
        )
    },
    // Show the new order straight away; the server's answer replaces it.
    onMutate: (policyIds) => {
      const key = retentionKeys.policies(repositoryId)
      const previous = queryClient.getQueryData<RetentionPolicy[]>(key)
      if (previous)
        queryClient.setQueryData(
          key,
          policyIds
            .map((id) => previous.find((p) => p.id === id))
            .filter((p): p is RetentionPolicy => Boolean(p)),
        )
      return { previous }
    },
    onSettled: invalidate,
  })
}

export const useDecideRetentionApproval = (repositoryId: string) => {
  const invalidate = useInvalidateFolder(repositoryId)
  return useMutation({
    mutationFn: ({
      approvalId,
      decision,
      note,
    }: {
      approvalId: string
      decision: 'approve' | 'reject'
      note?: string
    }) =>
      decision === 'approve'
        ? retentionApi.approve(approvalId, note)
        : retentionApi.reject(approvalId, note),
    onSuccess: invalidate,
  })
}

/** Ask the AI for drafts; nothing is saved, so no cache needs refreshing. */
export const useRetentionAiDraft = (repositoryId: string) =>
  useMutation({
    mutationFn: (body: RetentionAiDraftRequest) =>
      retentionApi.aiDraft(repositoryId, body),
  })

export const useBulkDecideRetentionApprovals = (repositoryId: string) => {
  const invalidate = useInvalidateFolder(repositoryId)
  return useMutation({
    mutationFn: ({
      decision,
      ids,
    }: {
      decision: 'approve' | 'reject'
      ids: string[]
    }) => retentionApi.bulkDecide(ids, decision),
    onSuccess: invalidate,
  })
}

export const useRetentionItemAction = (repositoryId: string) => {
  const invalidate = useInvalidateFolder(repositoryId)
  return useMutation({
    mutationFn: ({
      action,
      itemId,
    }: {
      action: 'restore' | 'unhide'
      itemId: string
    }) =>
      action === 'restore'
        ? retentionApi.restore(repositoryId, itemId)
        : retentionApi.unhide(repositoryId, itemId),
    onSuccess: invalidate,
  })
}

export const useDeleteRetentionItem = (repositoryId: string) => {
  const invalidate = useInvalidateFolder(repositoryId)
  return useMutation({
    mutationFn: (itemId: string) =>
      retentionApi.deletePermanently(repositoryId, itemId),
    onSuccess: invalidate,
  })
}

export const useLegalHold = (repositoryId: string) => {
  const invalidate = useInvalidateFolder(repositoryId)
  return useMutation({
    mutationFn: ({
      itemId,
      on,
      reason,
    }: {
      itemId: string
      on: boolean
      reason?: string
    }) => retentionApi.setLegalHold(repositoryId, itemId, on, reason),
    onSuccess: invalidate,
  })
}
