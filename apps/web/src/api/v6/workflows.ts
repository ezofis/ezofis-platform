import authUserStore from '../../stores/authUserStore'
import { axiosV6 } from '../axios'
import { apiErrorText, toMoveNextPayload } from './moveNextPayload'

export interface WorkflowBrowseCluster {
  key: string
  value: WorkflowBrowseItem[]
}

export interface WorkflowBrowseFilter {
  condition: string
  criteria: string
  value: string
}

export interface WorkflowBrowseFilterGroup {
  filters: WorkflowBrowseFilter[]
  groupCondition: string
}

export interface WorkflowBrowseItem {
  createdAt: string
  createdBy: string
  description: string
  flowStatus: string
  id: string
  modifiedAt: string | null
  modifiedBy: string | null
  name: string
}

export interface WorkflowBrowseMeta {
  currentPage: number
  itemsPerPage: number
  totalItems: number
}

export interface WorkflowBrowsePayload {
  currentPage: number
  filterBy: WorkflowBrowseFilterGroup[]
  groupBy: string
  hasReport: boolean
  hasSecurity: boolean
  itemsPerPage: number
  mode: string
  sortBy: {
    criteria: string
    order: string
  }
}

export interface WorkflowBrowseResponse {
  data: WorkflowBrowseCluster[]
  meta: WorkflowBrowseMeta
}

/** Normalized row shape used by the workflows table columns. */
export type WorkflowTableRow = WorkflowBrowseItem & {
  flowstatus: string
}

export const mapWorkflowBrowseItem = (
  item: WorkflowBrowseItem,
  groupKey?: string,
): WorkflowTableRow => ({
  ...item,
  flowstatus: item.flowStatus || groupKey || '',
})

export interface WorkflowOptionItem {
  disabled: boolean
  id: string
  name: string
}

export const createPublishedWorkflowBrowsePayload = (
  overrides?: Partial<WorkflowBrowsePayload>,
): WorkflowBrowsePayload => ({
  currentPage: 1,
  filterBy: [
    {
      filters: [
        {
          condition: 'IS_EQUALS_TO',
          criteria: 'flowStatus',
          value: 'PUBLISHED',
        },
      ],
      groupCondition: '',
    },
  ],
  groupBy: '',
  hasReport: true,
  hasSecurity: true,
  itemsPerPage: 100,
  mode: 'BROWSE',
  sortBy: { criteria: 'name', order: 'ASC' },
  ...overrides,
})

export const mapPublishedBrowseResponseToOptions = (
  response: WorkflowBrowseResponse | null,
): WorkflowOptionItem[] => {
  if (!response?.data?.length) return []

  const items = response.data.flatMap((cluster) => cluster.value ?? [])

  return items.map((workflow) => ({
    disabled: false,
    id: workflow.id,
    name: workflow.name || 'Untitled Workflow',
  }))
}

/** Published workflow status from GET /workflows (0 = draft, 1 = published). */
export const WORKFLOW_STATUS_PUBLISHED = 1

export interface V6WorkflowListItem {
  createdAtUtc: string
  description: string
  id: string
  name: string
  status: number
  triggerType: number
  version: number
}

export interface V6WorkflowListResponse {
  items: V6WorkflowListItem[]
}

export const mapPublishedWorkflowListToOptions = (
  response: V6WorkflowListResponse | null,
): WorkflowOptionItem[] =>
  (response?.items ?? [])
    .filter((workflow) => workflow.status === WORKFLOW_STATUS_PUBLISHED)
    .map((workflow) => ({
      disabled: false,
      id: workflow.id,
      name: workflow.name || 'Untitled Workflow',
    }))

export interface V6WorkflowDetail {
  flowJson?: any
  form?: any
  formId?: string | number
  formJson?: any
  id?: string
  name?: string
  steps?: any[]
  wFormId?: string | number
  workflowJson?: any
  settings?: {
    general?: {
      initiateUsing?: { formId?: string | number }
      name?: string
      requestTabs?: { id: string; label: string }[]
    }
  }
}

const getTenantHeaders = () => {
  const store = authUserStore.getState()
  const tenantId =
    store.session?.tenantId ||
    (store.identity as { tenantId?: string } | null)?.tenantId ||
    ''
  return { 'X-Tenant-Id': tenantId }
}

const getAllWorkflows = async (payload: WorkflowBrowsePayload) => {
  const response: { data: WorkflowBrowseResponse | null; error: string } = {
    data: null,
    error: '',
  }
  try {
    const { data, status } = await axiosV6({
      data: JSON.stringify(payload),
      headers: getTenantHeaders(),
      method: 'POST',
      url: '/workflow/all',
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data as WorkflowBrowseResponse
  } catch (e: unknown) {
    console.error(e)
    const err = e as { response?: { data?: string } }
    response.error = err?.response?.data || 'error fetching workflows'
  }
  return response
}

const getWorkflows = async () => {
  const response: { data: V6WorkflowListResponse | null; error: string } = {
    data: null,
    error: '',
  }
  try {
    const { data, status } = await axiosV6({
      headers: getTenantHeaders(),
      method: 'GET',
      url: '/workflows',
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data as V6WorkflowListResponse
  } catch (e: unknown) {
    console.error(e)
    const err = e as { response?: { data?: string } }
    response.error = err?.response?.data || 'error fetching workflows'
  }
  return response
}

const getWorkflowById = async (
  workflowId: string,
  { skipCancellation }: { skipCancellation?: boolean } = {},
) => {
  const response: { data: V6WorkflowDetail | null; error: string } = {
    data: null,
    error: '',
  }
  try {
    const { data, status } = await axiosV6({
      headers: getTenantHeaders(),
      method: 'GET',
      skipCancellation,
      url: `/workflows/${workflowId}`,
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data as V6WorkflowDetail
  } catch (e: unknown) {
    console.error(e)
    const err = e as { response?: { data?: string } }
    response.error = err?.response?.data || 'error fetching workflow'
  }
  return response
}

const startWorkflow = async (workflowId: string, formData: FormData) => {
  const response: { data: any; error: string } = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      data: formData,
      headers: {
        ...getTenantHeaders(),
        'accept': 'text/plain',
        'Content-Type': 'multipart/form-data',
      },
      method: 'POST',
      url: `/Workflows/${workflowId}/start`,
    })
    if (status !== 200 && status !== 201) throw new Error('invalid status code')
    response.data = data
    runRowSubWorkflows(data?.instanceId ?? data?.id)
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error starting workflow'
  }
  return response
}

export interface StartWorkflowJsonPayload {
  context?: string
  envType?: string
  formData?: Record<string, any>
  /** The first step's action picked on New request, when it has more than one. */
  startAction?: string
  /** Workflows with more than one form: every connected form, filled or not. */
  forms?: {
    filled: boolean
    formData?: Record<string, any>
    formId: string
  }[]
  stagedFiles?: {
    fieldId?: string
    fieldName?: string
    fileId: string
    fileName?: string
    itemId?: string
    jsonId?: string
    repositoryId: string
  }[]
}

// Preferred start endpoint for normal (non-AP-Agent) workflows — see the
// "Normal Workflow — Frontend Integration Guide" (PR #40, Aug 2026).
// formData is a flat object keyed by field jsonId; uploaded files go in
// stagedFiles (via uploadAndIndex.uploadWithOcr), not in formData.
const startWorkflowJson = async (
  workflowId: string,
  payload: StartWorkflowJsonPayload,
) => {
  const response: { data: any; error: string; requestKept?: boolean } = {
    data: null,
    error: '',
  }
  try {
    const { data, status } = await axiosV6({
      data: payload,
      headers: getTenantHeaders(),
      method: 'POST',
      url: `/Workflows/${workflowId}/start/json`,
    })
    if (status !== 200 && status !== 201) throw new Error('invalid status code')
    response.data = data
    runRowSubWorkflows(data?.instanceId ?? data?.id)
  } catch (e: unknown) {
    console.error(e)
    const err = e as {
      message?: string
      response?: {
        data?: string | { error?: string }
        headers?: Record<string, unknown>
      }
    }
    const body = err?.response?.data
    // The start failed but the server kept the request
    response.requestKept = Boolean(err?.response?.headers?.['x-request-kept'])
    // Plain text, or { error } (e.g. the forms a requester picked break the workflow's settings).
    response.error =
      (typeof body === 'string' ? body : body?.error) ||
      err?.message ||
      'error starting workflow'
  }
  return response
}

const raiseTicket = async (workflowId: string, payload: any) => {
  const response: { data: any; error: string } = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      data: payload,
      headers: getTenantHeaders(),
      method: 'POST',
      url: `/workflows/${workflowId}/raise-ticket`,
    })
    if (status !== 200 && status !== 201) throw new Error('invalid status code')
    response.data = data
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error raising ticket'
  }
  return response
}

const updateWorkflow = async (workflowId: string, payload: any) => {
  const response: { data: any; error: string } = {
    data: null,
    error: '',
  }
  try {
    const { data, status } = await axiosV6({
      data: payload,
      headers: getTenantHeaders(),
      method: 'PUT',
      url: `/workflows/${workflowId}`,
    })
    if (![200, 201, 202, 204].includes(status))
      throw new Error('invalid status code')
    response.data = data
  } catch (e: unknown) {
    console.error(e)
    const err = e as { response?: { data?: string } }
    response.error = err?.response?.data || 'error updating workflow'
  }
  return response
}

const createWorkflow = async (payload: any) => {
  const response: { data: any; error: string } = {
    data: null,
    error: '',
  }
  try {
    const { data, status } = await axiosV6({
      data: payload,
      headers: getTenantHeaders(),
      method: 'POST',
      url: '/workflows',
    })
    if (![200, 201, 202, 204].includes(status))
      throw new Error('invalid status code')
    response.data = data
  } catch (e: unknown) {
    console.error(e)
    const err = e as { response?: { data?: string } }
    response.error = err?.response?.data || 'error creating workflow'
  }
  return response
}

const getInboxList = async (
  workflowId: string,
  pageNumber: number,
  pageSize: number,
  instanceId?: string,
  transactionId?: string,
) => {
  const response: { data: any; error: string } = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      headers: getTenantHeaders(),
      method: 'GET',
      params: {
        pageNumber,
        pageSize,
        skipTotal: false,
        workflowId,
        ...(instanceId ? { instanceId } : {}),
        ...(transactionId ? { transactionId } : {}),
      },
      url: `/Workflows/inbox`,
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error fetching inbox list'
  }
  return response
}

const getSentList = async (
  workflowId: string,
  pageNumber: number,
  pageSize: number,
  instanceId?: string,
  transactionId?: string,
) => {
  const response: { data: any; error: string } = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      headers: getTenantHeaders(),
      method: 'GET',
      params: {
        pageNumber,
        pageSize,
        skipTotal: false,
        workflowId,
        ...(instanceId ? { instanceId } : {}),
        ...(transactionId ? { transactionId } : {}),
      },
      url: `/Workflows/sent`,
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error fetching sent list'
  }
  return response
}

const getCompletedList = async (
  workflowId: string,
  pageNumber: number,
  pageSize: number,
  instanceId?: string,
  transactionId?: string,
) => {
  const response: { data: any; error: string } = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      headers: getTenantHeaders(),
      method: 'GET',
      params: {
        pageNumber,
        pageSize,
        skipTotal: false,
        workflowId,
        ...(instanceId ? { instanceId } : {}),
        ...(transactionId ? { transactionId } : {}),
      },
      url: `/Workflows/completed`,
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error fetching completed list'
  }
  return response
}

export interface V6WorkflowInstanceCount {
  completedCount: number
  completedTableExists: boolean
  inboxCount: number
  inboxTableExists: boolean
  sentCount: number
  sentTableExists: boolean
  workflowId: string
}

const getInstanceCount = async (workflowId: string) => {
  const response: { data: V6WorkflowInstanceCount | null; error: string } = {
    data: null,
    error: '',
  }
  try {
    const { data, status } = await axiosV6({
      headers: getTenantHeaders(),
      method: 'GET',
      params: { workflowId },
      url: `/Workflows/instance-count`,
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data as V6WorkflowInstanceCount
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error fetching instance count'
  }
  return response
}

const deleteWorkflow = async (workflowId: string) => {
  const response: { data: any; error: string } = {
    data: null,
    error: '',
  }
  try {
    const { data, status } = await axiosV6({
      headers: getTenantHeaders(),
      method: 'DELETE',
      url: `/Workflows/${workflowId}`,
    })
    if (![200, 202, 204].includes(status))
      throw new Error('invalid status code')
    response.data = data
  } catch (e: unknown) {
    console.error(e)
    const err = e as { response?: { data?: string } }
    response.error = err?.response?.data || 'error deleting workflow'
  }
  return response
}

// "Start a sub-workflow for each table row": after a start or an action, ask
// the API to start the missing sub-requests. It skips rows that already have
// one, so a repeat call is harmless; failures never affect the action itself.
const runRowSubWorkflows = (processId?: string, blockId?: string) => {
  if (!processId) return
  axiosV6({
    headers: getTenantHeaders(),
    method: 'POST',
    params: blockId ? { blockId } : undefined,
    skipCancellation: true,
    url: `/workflow/rowSubWorkflows/${processId}`,
  } as any).catch(() => undefined)
}

const moveNext = async (instanceId: string, payload: any) => {
  const response: { data: any; error: string } = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      data: JSON.stringify(toMoveNextPayload(payload)),
      headers: getTenantHeaders(),
      method: 'POST',
      url: `/Workflows/instances/${instanceId}/move-next`,
    })
    if (status !== 200 && status !== 201 && status !== 204)
      throw new Error('invalid status code')
    response.data = data
    runRowSubWorkflows(instanceId, payload?.activityId)
  } catch (e: unknown) {
    console.error(e)
    response.error = apiErrorText(e, 'error moving to next step')
  }
  return response
}

/** Sends a request that finished on this End block back through the workflow. */
const reinitiate = async (instanceId: string, activityId: string) => {
  const response: { data: any; error: string } = { data: null, error: '' }
  try {
    const { data } = await axiosV6({
      data: JSON.stringify({ activityId }),
      headers: getTenantHeaders(),
      method: 'POST',
      url: `/Workflows/instances/${instanceId}/reinitiate`,
    })
    response.data = data
  } catch (e: unknown) {
    console.error(e)
    const err = e as {
      message?: string
      response?: { data?: { message?: string } }
    }
    response.error =
      err?.response?.data?.message || err?.message || 'error re-initiating'
  }
  return response
}

/**
 * Whether the signed-in user may re-initiate this finished request from the
 * End block: only users involved in the stages the End block allows.
 */
const getReinitiateEligibility = async (
  instanceId: string,
  activityId: string,
): Promise<boolean> => {
  try {
    const { data } = await axiosV6({
      headers: getTenantHeaders(),
      method: 'GET',
      params: { activityId },
      url: `/Workflows/instances/${instanceId}/reinitiate/eligibility`,
    })
    return data?.canReinitiate === true
  } catch (e: unknown) {
    console.error(e)
    return false
  }
}

export type RegenerateDocumentResponse = {
  attachmentId?: string
  documents?: {
    attachmentId?: string
    fileName?: string
    itemId?: string
    quoteType?: string
  }[]
  fileName?: string
  itemId?: string
}

/**
 * RFQ: re-generate the quote PDF(s) without moving the ticket. Allowed on the
 * Document Generate Agent step or any step after it; the previous PDFs are
 * retired once the new ones are archived.
 */
/** Saves one edited client field on the ticket straight away. */
const saveFtlClientField = async (
  workflowId: number | string,
  instanceId: number | string,
  payload: { fieldId: string; value: string },
) => {
  try {
    await axiosV6({
      data: JSON.stringify(payload),
      headers: getTenantHeaders(),
      method: 'POST',
      url: `/Workflows/${workflowId}/instances/${instanceId}/ftl/client-field`,
    })
    return { error: '' }
  } catch (e: unknown) {
    console.error(e)
    const err = e as {
      message?: string
      response?: { data?: { error?: string } }
    }
    return {
      error:
        err?.response?.data?.error || err?.message || 'error saving the field',
    }
  }
}

const regenerateDocument = async (
  workflowId: number | string,
  instanceId: number | string,
  payload: { activityId: string; formData?: string },
) => {
  const response: { data: null | RegenerateDocumentResponse; error: string } = {
    data: null,
    error: '',
  }
  try {
    const { data, status } = await axiosV6({
      data: JSON.stringify(payload),
      headers: getTenantHeaders(),
      method: 'POST',
      url: `/Workflows/${workflowId}/instances/${instanceId}/ftl/regenerate-document`,
    })
    if (status !== 200 && status !== 201) throw new Error('invalid status code')
    response.data = data
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: unknown } }
    const body = err?.response?.data
    response.error =
      (typeof body === 'string' && body) ||
      (body as { message?: string } | undefined)?.message ||
      err?.message ||
      'error regenerating document'
  }
  return response
}

export type RegenerateAgentResponse = {
  /** Raw `{ qualifier_result }` / `{ quote_result }` payload (JSON string). */
  agentResponseJson?: string
  /** Refreshed form fields keyed by jsonId (JSON string). */
  formDataJson?: string
}

/**
 * RFQ: re-run the Qualify / Quote agent on the ticket's uploaded file without
 * moving the ticket. Only allowed while the ticket is on that agent's step.
 */
const regenerateAgent = async (
  kind: 'qualifier' | 'quote',
  workflowId: number | string,
  instanceId: number | string,
  payload: { activityId: string },
) => {
  const response: { data: null | RegenerateAgentResponse; error: string } = {
    data: null,
    error: '',
  }
  try {
    const { data, status } = await axiosV6({
      data: JSON.stringify(payload),
      headers: getTenantHeaders(),
      method: 'POST',
      skipCancellation: true,
      url: `/Workflows/${workflowId}/instances/${instanceId}/ftl/regenerate-${kind}`,
    })
    if (status !== 200 && status !== 201) throw new Error('invalid status code')
    response.data = data
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: unknown } }
    const body = err?.response?.data
    response.error =
      (typeof body === 'string' && body) ||
      (body as { message?: string } | undefined)?.message ||
      err?.message ||
      `error regenerating ${kind}`
  }
  return response
}

const getApAgentJobStatus = async (jobId: string) => {
  const response: { data: any; error: string } = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      headers: getTenantHeaders(),
      method: 'GET',
      url: `/Workflows/ap-agent/jobs/${jobId}`,
    })
    if (status !== 200) throw new Error('invalid status code')
    if (data && data.message === 'Linking related records') {
      data.message = 'Linking PO Records'
    }
    response.data = data
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data ||
      err?.message ||
      'error fetching ap agent job status'
  }
  return response
}

/** Locates one workflow instance (request) by id, regardless of the user's lists. */
const locateInstance = async (
  workflowId: number | string,
  instanceId: number | string,
) => {
  const response: { data: any; error: string } = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      headers: getTenantHeaders(),
      method: 'GET',
      skipCancellation: true,
      url: `/Workflows/${workflowId}/instances/${instanceId}/locate`,
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error locating instance'
  }
  return response
}

const getInstanceHistory = async (
  workflowId: number | string,
  instanceId: number | string,
  /** Keep this call when another part of the page asks for the same history. */
  options?: { skipCancellation?: boolean },
) => {
  const response: { data: any; error: string } = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      headers: getTenantHeaders(),
      method: 'GET',
      skipCancellation: options?.skipCancellation,
      url: `/workflows/${workflowId}/instances/${instanceId}/history`,
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error fetching instance history'
  }
  return response
}

const getInstanceComments = async (
  workflowId: number | string,
  instanceId: number | string,
) => {
  const response: { data: any; error: string } = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      headers: getTenantHeaders(),
      method: 'GET',
      url: `/workflows/${workflowId}/instances/${instanceId}/comments`,
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error fetching comments'
  }
  return response
}

const addInstanceComment = async (
  workflowId: number | string,
  instanceId: number | string,
  payload: { comments: string; showTo: number },
) => {
  const response: { data: any; error: string } = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      data: JSON.stringify(payload),
      headers: getTenantHeaders(),
      method: 'POST',
      url: `/workflows/${workflowId}/instances/${instanceId}/comments`,
    })
    if (status !== 200 && status !== 201 && status !== 204)
      throw new Error('invalid status code')
    response.data = data
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error adding comment'
  }
  return response
}

// Re-checks the signed-in user's password before an action whose connection
// asks for it. { valid } — valid is true for users without a password (SSO).
const verifyActionPassword = async (password: string) => {
  const response: { data: { valid: boolean } | null; error: string } = {
    data: null,
    error: '',
  }
  try {
    const { data } = await axiosV6({
      data: JSON.stringify({ password }),
      headers: getTenantHeaders(),
      method: 'POST',
      url: '/auth/verify-password',
    })
    response.data = data
  } catch (e: unknown) {
    const err = e as { response?: { data?: { error?: string } } }
    response.error =
      err?.response?.data?.error || 'Could not check the password.'
  }
  return response
}

export interface ActionSignature {
  action: null | string
  id: string
  imageDataUrl: string
  signedAtUtc: string
  signedBy: string
  signedByEmail: null | string
  signedByName: null | string
  stage: null | string
}

// Signatures given on a request's actions (oldest first), for "Approval Signature".
const getActionSignatures = async (
  workflowId: number | string,
  instanceId: number | string,
): Promise<ActionSignature[]> => {
  const { data } = await axiosV6({
    headers: getTenantHeaders(),
    method: 'GET',
    url: `/workflows/${workflowId}/instances/${instanceId}/action-signatures`,
  })
  return Array.isArray(data) ? data : []
}

// Saves the signature drawn for an action (connection "Signature" switch).
const addActionSignature = async (
  workflowId: number | string,
  instanceId: number | string,
  payload: { action: string; imageDataUrl: string; stage?: string },
) => {
  const response: { data: any; error: string } = { data: null, error: '' }
  try {
    const { data } = await axiosV6({
      data: JSON.stringify(payload),
      headers: getTenantHeaders(),
      method: 'POST',
      url: `/workflows/${workflowId}/instances/${instanceId}/action-signatures`,
    })
    response.data = data
  } catch (e: unknown) {
    const err = e as {
      message?: string
      response?: { data?: { error?: string } }
    }
    response.error =
      err?.response?.data?.error ||
      err?.message ||
      'Could not save the signature.'
  }
  return response
}

const getInstanceAttachments = async (
  workflowId: number | string,
  instanceId: number | string,
) => {
  const response: { data: any; error: string } = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      headers: getTenantHeaders(),
      method: 'GET',
      // The request page and its panels read this list side by side. Cancelling
      // the earlier call made it look like a request with no files.
      skipCancellation: true,
      url: `/workflows/${workflowId}/instances/${instanceId}/attachments`,
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error fetching attachments'
  }
  return response
}

const addInstanceAttachment = async (
  workflowId: number | string,
  instanceId: number | string,
  payload:
    | FormData
    | {
        [key: string]: any
        contentType?: string
        file: string
        fileName?: string
        fileSize?: number
        repositoryId: number | string
        transactionId?: number | string
      },
) => {
  const response: { data: any; error: string } = { data: null, error: '' }
  try {
    let requestData: any
    let contentTypeHeader: string | undefined

    if (payload instanceof FormData) {
      requestData = payload
      contentTypeHeader = 'multipart/form-data'
    } else {
      const { repositoryId, ...rest } = payload
      requestData = JSON.stringify({
        ...rest,
        repositoryid: repositoryId,
      })
    }

    const { data, status } = await axiosV6({
      data: requestData,
      headers: {
        ...getTenantHeaders(),
        ...(contentTypeHeader ? { 'Content-Type': contentTypeHeader } : {}),
      },
      method: 'POST',
      url: `/workflows/${workflowId}/instances/${instanceId}/attachments`,
    })
    if (status !== 200 && status !== 201 && status !== 204)
      throw new Error('invalid status code')
    response.data = data
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error adding attachment'
  }
  return response
}

export interface V6FilterField {
  dataType: string
  name: string
  sqlColumnName: string
  supportedOperators: string[]
}

const EXCLUDED_FILTER_FIELD_DATA_TYPES = new Set([
  'FILE_UPLOAD',
  'DYNAMIC_TABLE',
  'TABLE',
])

export const isExcludedFilterFieldDataType = (dataType: unknown) =>
  EXCLUDED_FILTER_FIELD_DATA_TYPES.has(String(dataType || '').toUpperCase())

export interface V6ControlValuesResponse {
  columnName: string
  jsonId: string
  status: string
  values: string[]
  wFormControlName: string
  wFormId: string
}

export interface V6FilterFieldsResponse {
  fields: V6FilterField[]
  formId: string
  workflowId: string
}

export interface V6SearchFilterClause {
  condition: string
  criteria: string
  dataType?: string
  value?: any
  values?: any[]
  valueTo?: string
}

export interface V6SearchPayload {
  filterBy: V6SearchFilterClause[]
  currentPage?: number
  groupBy?: string
  itemsPerPage?: number
  sortBy?: V6SearchSortBy
}

export interface V6SearchResponse {
  data: {
    key: string
    value: any[]
  }[]
  meta: {
    currentPage: number
    itemsPerPage: number
    totalItems: number
  }
  tableExists?: boolean
}

export interface V6SearchSortBy {
  criteria: string
  order: string
}

const getFilterFields = async (workflowId: string) => {
  const response: { data: V6FilterFieldsResponse | null; error: string } = {
    data: null,
    error: '',
  }
  try {
    const { data, status } = await axiosV6({
      headers: getTenantHeaders(),
      method: 'GET',
      url: `/workflows/${workflowId}/filter-fields`,
    })
    if (status !== 200) throw new Error('invalid status code')
    const payload = data as V6FilterFieldsResponse
    response.data = {
      ...payload,
      fields: Array.isArray(payload?.fields)
        ? payload.fields.filter(
            (field) => !isExcludedFilterFieldDataType(field.dataType),
          )
        : [],
    }
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error fetching filter fields'
  }
  return response
}

const getControlValues = async (workflowId: string, controlName: string) => {
  const response: { data: V6ControlValuesResponse | null; error: string } = {
    data: null,
    error: '',
  }
  try {
    const { data, status } = await axiosV6({
      headers: getTenantHeaders(),
      method: 'GET',
      url: `/workflows/${workflowId}/control-values/${encodeURIComponent(controlName)}`,
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data as V6ControlValuesResponse
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error fetching control values'
  }
  return response
}

const searchTickets = async (workflowId: string, payload: V6SearchPayload) => {
  const response: { data: V6SearchResponse | null; error: string } = {
    data: null,
    error: '',
  }
  try {
    const { data, status } = await axiosV6({
      data: payload,
      headers: getTenantHeaders(),
      method: 'POST',
      url: `/workflows/${workflowId}/filter/search`,
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data as V6SearchResponse
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data || err?.message || 'error searching tickets'
  }
  return response
}

export const shareFile = async (
  instanceId: string,
  payload: {
    action?: number
    addToUserList?: boolean
    email: string
    expiresAtUtc?: string
    itemId: string
    message: string
    repositoryId: string
  },
) => {
  const res = await axiosV6.post(
    `/workflows/instances/${instanceId}/share-file`,
    payload,
  )
  return res.data
}

export const getWorkflowsByActivity = async (
  workflowId: string,
  activityIds: string[],
  pageNumber: number = 1,
  pageSize: number = 100,
) => {
  const response: { data: any; error: string } = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      data: {
        activityIds,
        pageNumber,
        pageSize,
        workflowId,
      },
      headers: getTenantHeaders(),
      method: 'POST',
      // The dedupe key ignores the body, so calls for other workflows or
      // stages would otherwise abort this one.
      skipCancellation: true,
      url: '/workflows/by-activity',
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data ||
      err?.message ||
      'error fetching workflows by activity'
  }
  return response
}

export interface AllWorkflowsInboxGroup {
  /** Of the fetched items only: everything not counted as new today. */
  earlierCount: number
  /** Up to itemsPerWorkflow rows, same shape as GET /Workflows/inbox items. */
  items: any[]
  /** Of the fetched items only: landed in this user's inbox today (UTC). */
  newTodayCount: number
  /** Exact open tickets for this user on this workflow (not capped). */
  totalCount: number
  workflowId: string
  workflowName: string
}

export interface AllWorkflowsInboxResponse {
  /** Sum of every group's totalCount. */
  totalCount: number
  /** Only workflows with open tickets, highest totalCount first. */
  workflows: AllWorkflowsInboxGroup[]
}

export interface V6ActivityCountItem {
  activityId: string
  count: number
}

export interface V6WorkflowsByActivityCountsResponse {
  fullCount: number
  items: V6ActivityCountItem[]
  workflowId: string
}

/**
 * GET /Workflows/inbox/all-workflows: the current user's open inbox for every
 * workflow they can access, in one call, grouped by workflow.
 */
export const getAllWorkflowsInbox = async (
  itemsPerWorkflow = 20,
): Promise<AllWorkflowsInboxResponse> => {
  const { data } = await axiosV6({
    headers: getTenantHeaders(),
    method: 'GET',
    params: { itemsPerWorkflow },
    skipCancellation: true,
    url: `/Workflows/inbox/all-workflows`,
  })
  const workflows: AllWorkflowsInboxGroup[] = Array.isArray(data?.workflows)
    ? data.workflows.map((group: Partial<AllWorkflowsInboxGroup>) => ({
        earlierCount: Number(group.earlierCount) || 0,
        items: Array.isArray(group.items) ? group.items : [],
        newTodayCount: Number(group.newTodayCount) || 0,
        totalCount: Number(group.totalCount) || 0,
        workflowId: String(group.workflowId || ''),
        workflowName: String(group.workflowName || ''),
      }))
    : []
  return {
    totalCount:
      Number(data?.totalCount) ||
      workflows.reduce((sum, group) => sum + group.totalCount, 0),
    workflows,
  }
}

export const getWorkflowsByActivityCounts = async (
  workflowId: string,
  activityIds: string[],
) => {
  const response: {
    data: V6WorkflowsByActivityCountsResponse | null
    error: string
  } = { data: null, error: '' }
  try {
    const { data, status } = await axiosV6({
      data: {
        activityIds,
        workflowId,
      },
      headers: getTenantHeaders(),
      method: 'POST',
      // The dedupe key ignores the body, so calls for other workflows or
      // stages would otherwise abort this one.
      skipCancellation: true,
      url: '/Workflows/by-activity/counts',
    })
    if (status !== 200) throw new Error('invalid status code')
    response.data = data as V6WorkflowsByActivityCountsResponse
  } catch (e: unknown) {
    console.error(e)
    const err = e as { message?: string; response?: { data?: string } }
    response.error =
      err?.response?.data ||
      err?.message ||
      'error fetching workflows by activity counts'
  }
  return response
}

export const workflowsApiV6 = {
  addActionSignature,
  addInstanceAttachment,
  addInstanceComment,
  createWorkflow,
  deleteWorkflow,
  locateInstance,
  moveNext,
  raiseTicket,
  regenerateAgent,
  regenerateDocument,
  reinitiate,
  saveFtlClientField,
  searchTickets,
  shareFile,
  startWorkflow,
  startWorkflowJson,
  updateWorkflow,
  verifyActionPassword,
  getActionSignatures,
  getAllWorkflows,
  getApAgentJobStatus,
  getCompletedList,
  getControlValues,
  getFilterFields,
  getInboxList,
  getInstanceAttachments,
  getInstanceComments,
  getInstanceCount,
  getInstanceHistory,
  getReinitiateEligibility,
  getSentList,
  getWorkflowById,
  getWorkflows,
  getWorkflowsByActivity,
  getWorkflowsByActivityCounts,
}

export default workflowsApiV6
