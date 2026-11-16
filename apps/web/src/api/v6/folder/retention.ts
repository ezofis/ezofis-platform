import { axiosV6 } from '../../axios'
import { getV6ApiErrorMessage } from '../auth'

/**
 * Folder retention (Settings › Folder Configuration › Retention Policy).
 * A policy belongs to one folder (repository id). Policies run top to bottom and
 * the first one that matches a document wins. Tenant admins only.
 */

export type RetentionAction =
  'archive' | 'no_action' | 'permanent_delete' | 'soft_delete'
/** One AI draft, checked against the folder and counted; it is never saved by the AI and arrives turned off. */
export interface RetentionAiDraft {
  confidence: number
  matchCount: number
  policy: RetentionPolicyInput
  reason: string
}
export interface RetentionAiDraftRequest {
  mode: 'prompt' | 'suggest'
  action?: RetentionAction
  folderName?: string
  locale?: string
  maxDrafts?: number
  prompt?: string
}
export interface RetentionAiDraftResult {
  drafts: RetentionAiDraft[]
  question: null | string
  warnings: string[]
}
export interface RetentionApproval {
  action: RetentionAction
  decidedAtUtc: null | string
  decidedBy: null | string
  decisionNote: null | string
  id: string
  itemId: string
  itemName: null | string
  policyId: string
  policyName: null | string
  repositoryId: string
  repositoryName: null | string
  requestedAtUtc: string
  status: string
}

export interface RetentionAuditEntry {
  actorKind: 'system' | 'user'
  actorUserId: null | string
  createdAtUtc: string
  detailsJson: null | string
  dryRun: boolean
  event: string
  id: number
  itemId: null | string
  itemName: null | string
  policyId: null | string
  policyName: null | string
  repositoryId: string
  runId: null | string
}

export interface RetentionAuditPage {
  entries: RetentionAuditEntry[]
  page: number
  pageSize: number
  total: number
}

export interface RetentionCondition {
  field: string
  op: RetentionOperator | string
  value: string
}

export interface RetentionConditionField {
  dataType: 'date' | 'number' | 'text'
  key: string
  label: string
  operators: string[]
  options: string[]
}

export interface RetentionDecisionResult {
  approvalId: string
  message: null | string
  outcome: string
}

export type RetentionDurationUnit = 'days' | 'months' | 'years'

/** Who uploaded a document, when, its size and its own values; also for archived or binned documents. */
export interface RetentionItemDetails {
  daysLeft: null | number
  fields: { label: string; value: string }[]
  fileName: null | string
  fileSize: null | number
  fileType: null | string
  hasFile: boolean
  itemId: string
  legalHold: boolean
  policyName: null | string
  since: null | string
  state: 'active' | 'archived' | 'bin'
  uploadedAtUtc: null | string
  uploadedBy: null | string
}

export interface RetentionItemState {
  hidden: boolean
  inBin: boolean
  itemId: string
  legalHold: boolean
  retentionExempt: boolean
}

export type RetentionMatchType = 'all' | 'any'

export type RetentionOperator =
  'contains' | 'equals' | 'greater_than' | 'less_than' | 'not_equals'

export type RetentionOutcome =
  'held' | 'needs_approval' | 'no_action' | 'would_apply'

export interface RetentionPolicy {
  action: RetentionAction
  aiGenerated: boolean
  conditions: RetentionCondition[]
  createdAtUtc: string
  description: null | string
  durationUnit: RetentionDurationUnit
  durationValue: number
  id: string
  isEnabled: boolean
  matchType: RetentionMatchType
  modifiedAtUtc: null | string
  name: string
  notifyOwner: boolean
  repositoryId: string
  requireApproval: boolean
  sortOrder: number
  triggerSource: string
}

export interface RetentionPolicyInput {
  action: RetentionAction
  aiGenerated: boolean
  conditions: RetentionCondition[]
  description: null | string
  durationUnit: RetentionDurationUnit
  durationValue: number
  isEnabled: boolean
  matchType: RetentionMatchType
  name: string
  notifyOwner: boolean
  requireApproval: boolean
  triggerSource: string
}

export interface RetentionPreviewResult {
  evaluatedOn: string
  rows: RetentionPreviewRow[]
  total: number
  warnings: string[]
}

export interface RetentionPreviewRow {
  action: RetentionAction
  ageDays: number
  fileName: null | string
  itemId: string
  outcome: RetentionOutcome
  policyId: string
  policyName: string
  triggerDate: null | string
}

/** One retention run in a folder, grouped by policy with the documents each touched. */
export interface RetentionRun {
  dryRun: boolean
  endedAtUtc: string
  /** sweep | manual | purge; null when a later run the same day replaced the run record. */
  kind: null | string
  policies: RetentionRunPolicy[]
  runId: string
  startedAtUtc: string
  total: number
}

export interface RetentionRunItem {
  atUtc: string
  event: string
  itemId: null | string
  itemName: null | string
}

export interface RetentionRunPolicy {
  count: number
  items: RetentionRunItem[]
  /** null = permanent removal (not tied to one policy). */
  policyId: null | string
  policyName: null | string
}

export interface RetentionSources {
  conditionFields: RetentionConditionField[]
  triggerSources: RetentionTriggerSource[]
}

export interface RetentionStoredItem {
  daysLeft: null | number
  fileName: null | string
  itemId: string
  legalHold: boolean
  purgeAfterUtc: null | string
  since: string
  state: 'bin' | 'hidden'
  policyId?: null | string
  policyName?: null | string
  /** A few of the document's own values (e.g. "Proseware Inc · INV-1010") to tell same-name files apart. */
  summary?: null | string
  uploadedAtUtc?: null | string
}

export interface RetentionTriggerSource {
  key: string
  kind: 'field' | 'system'
  label: string
  suggestedRole: 'effective' | 'expiry' | null
}

/** The API's `{ error, errors[] }` as one readable message. */
export const retentionErrorMessage = (
  error: unknown,
  fallback: string,
): string => {
  const data = (error as { response?: { data?: { errors?: string[] } } })
    ?.response?.data
  if (Array.isArray(data?.errors) && data.errors.length > 0)
    return data.errors.join(' ')
  return getV6ApiErrorMessage(data, fallback)
}

const base = (repositoryId: string) =>
  `/repositories/${encodeURIComponent(repositoryId)}/retention`

export const retentionApi = {
  /** AI drafts for this folder (503 when AI suggestions are off or unavailable). */
  aiDraft: async (repositoryId: string, body: RetentionAiDraftRequest) =>
    (
      await axiosV6.post<RetentionAiDraftResult>(
        `${base(repositoryId)}/ai/draft`,
        body,
        { skipCancellation: true },
      )
    ).data,

  approve: async (approvalId: string, note?: string) =>
    (
      await axiosV6.post<RetentionDecisionResult>(
        `/retention/approvals/${encodeURIComponent(approvalId)}/approve`,
        { note: note || null },
      )
    ).data,

  audit: async (
    repositoryId: string,
    page = 1,
    pageSize = 50,
    itemId?: string,
  ) =>
    (
      await axiosV6.get<RetentionAuditPage>(`${base(repositoryId)}/audit`, {
        params: { itemId, page, pageSize },
      })
    ).data,

  /** Approve or reject several requests at once; each is decided on its own. */
  bulkDecide: async (ids: string[], decision: 'approve' | 'reject') =>
    (
      await axiosV6.post<RetentionDecisionResult[]>(
        '/retention/approvals/bulk',
        { decision, ids },
      )
    ).data,

  createPolicy: async (repositoryId: string, input: RetentionPolicyInput) =>
    (
      await axiosV6.post<RetentionPolicy>(
        `${base(repositoryId)}/policies`,
        input,
      )
    ).data,

  /** Removes one archived or binned document for good (file and record). */
  deletePermanently: async (repositoryId: string, itemId: string) =>
    (
      await axiosV6.post<RetentionDecisionResult>(
        `/repositories/${encodeURIComponent(repositoryId)}/items/${encodeURIComponent(itemId)}/delete-permanently`,
      )
    ).data,

  deletePolicy: async (repositoryId: string, policyId: string) => {
    await axiosV6.delete(
      `${base(repositoryId)}/policies/${encodeURIComponent(policyId)}`,
    )
  },

  hiddenAndBin: async (repositoryId: string, kind?: 'bin' | 'hidden') =>
    (
      await axiosV6.get<RetentionStoredItem[]>(
        `${base(repositoryId)}/hidden-and-bin`,
        { params: { kind } },
      )
    ).data,

  itemDetails: async (repositoryId: string, itemId: string) =>
    (
      await axiosV6.get<RetentionItemDetails>(
        `${base(repositoryId)}/items/${encodeURIComponent(itemId)}/details`,
      )
    ).data,

  /** The document's file for preview, also when archived or in the bin (admins only, from these screens). */
  itemFile: async (repositoryId: string, itemId: string) =>
    (
      await axiosV6.get<Blob>(
        `/repositories/${encodeURIComponent(repositoryId)}/items/${encodeURIComponent(itemId)}/file`,
        {
          params: { disposition: 'inline', retained: true },
          responseType: 'blob',
          skipCancellation: true,
        },
      )
    ).data,

  itemState: async (repositoryId: string, itemId: string) =>
    (
      await axiosV6.get<RetentionItemState>(
        `/repositories/${encodeURIComponent(repositoryId)}/items/${encodeURIComponent(itemId)}/retention-state`,
      )
    ).data,

  listApprovals: async (repositoryId?: string, status = 'pending') =>
    (
      await axiosV6.get<RetentionApproval[]>('/retention/approvals', {
        params: { repositoryId, status },
      })
    ).data,

  listPolicies: async (repositoryId: string) =>
    (await axiosV6.get<RetentionPolicy[]>(`${base(repositoryId)}/policies`))
      .data,

  preview: async (
    repositoryId: string,
    body: { limit?: number; policy?: RetentionPolicyInput; policyId?: string },
  ) =>
    (
      await axiosV6.post<RetentionPreviewResult>(
        `${base(repositoryId)}/preview`,
        body,
        // Several previews may run for the same folder (wizard + next run).
        { skipCancellation: true },
      )
    ).data,

  reject: async (approvalId: string, note?: string) =>
    (
      await axiosV6.post<RetentionDecisionResult>(
        `/retention/approvals/${encodeURIComponent(approvalId)}/reject`,
        { note: note || null },
      )
    ).data,

  reorder: async (repositoryId: string, policyIds: string[]) =>
    (
      await axiosV6.put<RetentionPolicy[]>(
        `${base(repositoryId)}/policies/order`,
        {
          policyIds,
        },
      )
    ).data,

  restore: async (repositoryId: string, itemId: string) =>
    (
      await axiosV6.post<RetentionItemState>(
        `/repositories/${encodeURIComponent(repositoryId)}/items/${encodeURIComponent(itemId)}/restore`,
      )
    ).data,

  runs: async (repositoryId: string, take = 20) =>
    (
      await axiosV6.get<RetentionRun[]>(`${base(repositoryId)}/runs`, {
        params: { take },
      })
    ).data,

  sources: async (repositoryId: string) =>
    (await axiosV6.get<RetentionSources>(`${base(repositoryId)}/sources`)).data,

  unhide: async (repositoryId: string, itemId: string) =>
    (
      await axiosV6.post<RetentionItemState>(
        `/repositories/${encodeURIComponent(repositoryId)}/items/${encodeURIComponent(itemId)}/unhide`,
      )
    ).data,

  updatePolicy: async (
    repositoryId: string,
    policyId: string,
    input: RetentionPolicyInput,
  ) =>
    (
      await axiosV6.put<RetentionPolicy>(
        `${base(repositoryId)}/policies/${encodeURIComponent(policyId)}`,
        input,
      )
    ).data,

  /** Distinct existing values of a condition field in this folder, filtered by `search` (type-ahead). */
  values: async (
    repositoryId: string,
    field: string,
    search: string,
    limit = 20,
  ) =>
    (
      await axiosV6.get<string[]>(`${base(repositoryId)}/values`, {
        params: { field, limit, search: search || undefined },
        skipCancellation: true,
      })
    ).data,

  setEnabled: async (
    repositoryId: string,
    policyId: string,
    isEnabled: boolean,
  ) =>
    (
      await axiosV6.patch<RetentionPolicy>(
        `${base(repositoryId)}/policies/${encodeURIComponent(policyId)}/enabled`,
        { isEnabled },
      )
    ).data,

  setLegalHold: async (
    repositoryId: string,
    itemId: string,
    on: boolean,
    reason?: string,
  ) =>
    (
      await axiosV6.put<RetentionItemState>(
        `/repositories/${encodeURIComponent(repositoryId)}/items/${encodeURIComponent(itemId)}/legal-hold`,
        { on, reason: reason || null },
      )
    ).data,
}
