import type { Option } from '@/types/option'
import { isSubWorkflowIdSet } from '@/features/sub-workflow/utils/blockSettings'

export interface HumanTaskIssue {
  code: HumanTaskIssueCode
  tab: HumanTaskTab
}

export type HumanTaskIssueCode =
  | 'actedActivityMissing'
  | 'dynamicUserField'
  | 'groupsMissing'
  | 'masterColumnMissing'
  | 'noAssignee'
  | 'noRoutes'
  | 'pdfTemplateInvalid'
  | 'sla'
  | 'subWorkflowMissing'
  | 'usersMissing'

export type HumanTaskTab =
  'actions' | 'after' | 'deadline' | 'email' | 'people' | 'routes' | 'start'

interface Input {
  data: Record<string, unknown>
  outgoingRouteCount: number
  /** Generate PDF's template JSON only exists on Manual User steps. */
  usesPdfTemplate: boolean
  /** The message GeneralTab shows under the dynamic user field, if any. */
  dynamicUserFieldError?: string
  /** The first block SLA error, as the panel Save would report it. */
  slaError?: string | null
}

const ASSIGNEE_SWITCHES = [
  'allUsers',
  'isUserEnabled',
  // Start step only: any signed-in portal user can start it.
  'allowPortalUsers',
  'isGroupEnabled',
  'isManagerEnabled',
  'isToRequesterEnabled',
  'isDynamicUserEnabled',
  'isMasterUserEnabled',
  'isActedActivityEnabled',
  'isCoordinatorEnabled',
] as const

const isNonEmptyList = (value: unknown) =>
  Array.isArray(value) && value.length > 0

const isInvalidJson = (value: unknown) => {
  if (typeof value !== 'string' || !value.trim()) return false
  try {
    JSON.parse(value)
    return false
  } catch {
    return true
  }
}

export type DynamicUserFieldProblem =
  'gone' | 'missing' | 'noEmails' | 'unsupported'

/** Why the Dynamic User field can't be used yet, or undefined when it can. */
export function getDynamicUserFieldProblem({
  emailFieldOptions,
  fieldOptions,
  nodeData,
  noEmailOptionFieldIds,
}: {
  emailFieldOptions: Option[]
  fieldOptions: Option[]
  nodeData: Record<string, unknown>
  noEmailOptionFieldIds: string[]
}): DynamicUserFieldProblem | undefined {
  const fieldId = nodeData.dynamicUserField
    ? String(nodeData.dynamicUserField)
    : ''
  if (!fieldId) return 'missing'
  // Options are still loading, or no form is connected to check against.
  if (fieldOptions.length === 0) return undefined
  if (!fieldOptions.some((o) => String(o.id) === fieldId)) return 'gone'
  if (!emailFieldOptions.some((o) => String(o.id) === fieldId))
    return 'unsupported'
  if (noEmailOptionFieldIds.includes(fieldId)) return 'noEmails'
  return undefined
}

/**
 * What a Human task step still needs, in tab order. Shown in the panel header
 * and as "to fix" badges on the tabs; it never blocks Save on its own (only
 * the block SLA check does, as before).
 */
export function getHumanTaskIssues({
  data,
  dynamicUserFieldError,
  outgoingRouteCount,
  slaError,
  usesPdfTemplate,
}: Input): HumanTaskIssue[] {
  const issues: HumanTaskIssue[] = []
  const add = (tab: HumanTaskTab, code: HumanTaskIssueCode) =>
    issues.push({ code, tab })

  if (!ASSIGNEE_SWITCHES.some((key) => Boolean(data[key])))
    add('people', 'noAssignee')
  if (data.isUserEnabled && !isNonEmptyList(data.selectedUsers))
    add('people', 'usersMissing')
  if (data.isGroupEnabled && !isNonEmptyList(data.selectedGroups))
    add('people', 'groupsMissing')
  if (data.isDynamicUserEnabled && dynamicUserFieldError)
    add('people', 'dynamicUserField')
  if (data.isMasterUserEnabled && !String(data.masterUserColumn ?? '').trim())
    add('people', 'masterColumnMissing')
  if (data.isActedActivityEnabled && !data.actedActivityBlockId)
    add('people', 'actedActivityMissing')

  if (slaError) add('deadline', 'sla')

  if (data.workflowInitiator && !isSubWorkflowIdSet(data.subWorkflowId))
    add('after', 'subWorkflowMissing')
  if (
    usesPdfTemplate &&
    data.generatePDF &&
    isInvalidJson(data.pdfTemplateJson ?? data.pdfTemplate)
  )
    add('after', 'pdfTemplateInvalid')

  if (outgoingRouteCount === 0) add('routes', 'noRoutes')

  return issues
}

const isOn = (value: unknown) => Boolean(value)
const hasItems = (value: unknown) => Array.isArray(value) && value.length > 0
const isCustomAccess = (value: unknown) =>
  value !== undefined && value !== null && String(value).toUpperCase() !== 'ALL'

/** Something on the Actions tab is set: a requirement, checklist or field access. */
export const hasActionsSetUp = (data: Record<string, unknown>) =>
  isOn(data.documentRequired) ||
  isOn(data.userSignature) ||
  isOn(data.documentSign) ||
  isOn(data.formView) ||
  hasItems(data.checklistItems) ||
  hasItems(data.mandatoryFields) ||
  isCustomAccess(data.formEditAccess) ||
  isCustomAccess(data.formVisibilityAccess)

/** Something on the After tab is set: a file to create or a workflow to start. */
export const hasAfterSetUp = (data: Record<string, unknown>) =>
  isOn(data.generatePDF) ||
  isOn(data.convertAttachmentsToPdf) ||
  isOn(data.generateCSV) ||
  isOn(data.workflowInitiator)
