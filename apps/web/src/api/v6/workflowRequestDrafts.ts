import { axiosV6 } from '../axios'

// Auto-saved drafts of new requests (portal New Submission). The API only ever
// returns the signed-in user's own drafts.

export type DraftSaveOutcome =
  | { currentVersion: number; kind: 'conflict'; submitted: boolean }
  | { kind: 'error'; message: string }
  | { kind: 'gone' }
  | { kind: 'saved'; version: number }

export type WorkflowRequestDraft = WorkflowRequestDraftSummary & {
  formValues: Record<string, unknown>
  instanceId: null | string
}

export type WorkflowRequestDraftSummary = {
  createdAt: string
  id: string
  portalId: null | string
  status: 'DRAFT' | 'SUBMITTED'
  updatedAt: string
  version: number
  workflowId: string
}

const BASE = '/workflow-request-drafts'

type ErrorWithResponse = {
  message?: string
  response?: {
    data?: { currentVersion?: number; error?: string }
    status?: number
  }
}

export const listWorkflowRequestDrafts = async (filters: {
  portalId?: string
  workflowId?: string
}) => {
  try {
    const { data } = await axiosV6.get<WorkflowRequestDraftSummary[]>(BASE, {
      params: filters,
      skipCancellation: true,
    })
    return { data: Array.isArray(data) ? data : [], error: '' }
  } catch (error) {
    const err = error as ErrorWithResponse
    return {
      data: [] as WorkflowRequestDraftSummary[],
      error: err.response?.data?.error || err.message || 'Error',
    }
  }
}

export const getWorkflowRequestDraft = async (draftId: string) => {
  try {
    const { data } = await axiosV6.get<WorkflowRequestDraft>(
      `${BASE}/${encodeURIComponent(draftId)}`,
    )
    return { data, error: '' }
  } catch (error) {
    const err = error as ErrorWithResponse
    return {
      data: null,
      error: err.response?.data?.error || err.message || 'Error',
    }
  }
}

export const saveWorkflowRequestDraft = async (
  draftId: string,
  body: {
    formValues: Record<string, unknown>
    portalId?: string
    version: number
    workflowId: string
  },
): Promise<DraftSaveOutcome> => {
  try {
    const { data } = await axiosV6.put<{ version: number }>(
      `${BASE}/${encodeURIComponent(draftId)}`,
      body,
      // Every save must reach the API; the shared client would cancel the
      // previous identical request otherwise.
      { skipCancellation: true },
    )
    return { kind: 'saved', version: data.version }
  } catch (error) {
    const err = error as ErrorWithResponse
    const status = err.response?.status
    if (status === 409) {
      return {
        currentVersion: Number(err.response?.data?.currentVersion || 0),
        kind: 'conflict',
        submitted: /submitted/i.test(err.response?.data?.error || ''),
      }
    }
    if (status === 404) return { kind: 'gone' }
    return {
      kind: 'error',
      message: err.response?.data?.error || err.message || 'Error',
    }
  }
}

export const markWorkflowRequestDraftSubmitted = async (
  draftId: string,
  instanceId?: null | string,
) => {
  try {
    await axiosV6.post(
      `${BASE}/${encodeURIComponent(draftId)}/submitted`,
      { instanceId: instanceId || null },
      { skipCancellation: true },
    )
    return { error: '' }
  } catch (error) {
    const err = error as ErrorWithResponse
    return { error: err.response?.data?.error || err.message || 'Error' }
  }
}

export const deleteWorkflowRequestDraft = async (draftId: string) => {
  try {
    await axiosV6.delete(`${BASE}/${encodeURIComponent(draftId)}`)
    return { error: '' }
  } catch (error) {
    const err = error as ErrorWithResponse
    // Already gone (or never saved): nothing left to delete
    if (err.response?.status === 404) return { error: '' }
    return { error: err.response?.data?.error || err.message || 'Error' }
  }
}
