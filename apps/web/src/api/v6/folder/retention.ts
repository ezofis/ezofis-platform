import { axiosV6 } from '../../axios'
import { getV6ApiErrorMessage } from '../auth'

/**
 * Folder retention (Settings › Folder Configuration › Retention Policy).
 * A policy belongs to one folder (repository id). Policies run top to bottom and
 * the first one that matches a document wins. Tenant admins only.
 */

export type RetentionAction =
  'archive' | 'no_action' | 'permanent_delete' | 'soft_delete'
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

  createPolicy: async (repositoryId: string, input: RetentionPolicyInput) =>
    (
      await axiosV6.post<RetentionPolicy>(
        `${base(repositoryId)}/policies`,
        input,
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
