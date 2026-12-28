import type { Edge, Node } from '@xyflow/react'
import { isBuiltInDocumentApproval } from '@/pages/dashboard/workflows/document-approval/isBuiltInDocumentApproval'
import { validateAgentNode } from './agentNode'
import { readAgentNode } from './agentNode'
import { type MultiFormSettings, validateMultiFormSettings } from './multiForm'
import { getNodeToolType, NODE_TOOL_TYPE } from './nodeToolTypes'

export type InitiateUsingType = 'DOCUMENT' | 'FORM' | 'DOCUMENT_FORM'

export const normalizeInitiateUsing = (
  val?: string | null,
): InitiateUsingType => {
  const s = String(val || '')
    .toUpperCase()
    .replace(/[-_]/g, '')
  if (s === 'DOCUMENT') return 'DOCUMENT'
  if (s === 'FORM') return 'FORM'
  return 'DOCUMENT_FORM'
}

/**
 * Checks whether a given field value is genuinely filled.
 * Returns false for null, undefined, empty/whitespace strings, "0", 0, negative numbers,
 * "null", "undefined", template placeholders like "{{formId}}", or empty objects.
 */
export const isFilledValue = (val: unknown): boolean => {
  if (val === null || val === undefined) return false

  if (typeof val === 'number') {
    return !isNaN(val) && val > 0
  }

  if (typeof val === 'string') {
    const trimmed = val.trim()
    if (!trimmed) return false
    if (
      trimmed === '0' ||
      trimmed === 'null' ||
      trimmed === 'undefined' ||
      trimmed === 'false' ||
      trimmed === 'NaN'
    ) {
      return false
    }
    if (trimmed.startsWith('{{') && trimmed.endsWith('}}')) {
      return false
    }
    const num = Number(trimmed)
    if (!isNaN(num) && num <= 0) {
      return false
    }
    return true
  }

  if (typeof val === 'object') {
    if (Array.isArray(val)) {
      return val.length > 0
    }
    if ('id' in (val as Record<string, unknown>)) {
      return isFilledValue((val as Record<string, unknown>).id)
    }
    return Object.keys(val as Record<string, unknown>).length > 0
  }

  return Boolean(val)
}

export interface WorkflowValidationErrors {
  folder?: string
  form?: string
  /** "More than one form" settings (forms list or the pick limit). */
  multiForm?: string
  name?: string
}

export interface WorkflowValidationResult {
  errors: WorkflowValidationErrors
  isValid: boolean
  failedSection?: 'general' | 'configuration'
  firstError?: string
}

export const validateWorkflowSettings = (settings: {
  folder?: string | number | null
  form?: string | number | null
  initiateUsing?: string | null
  /** Checked only when the workflow uses more than one form. */
  multiForm?: MultiFormSettings | null
  status?: string | null
  workflowName?: string | null
}): WorkflowValidationResult => {
  const isDraft = String(settings.status || '').toLowerCase() === 'draft'
  if (isDraft) {
    return { errors: {}, isValid: true }
  }

  const errors: WorkflowValidationErrors = {}
  let firstError: string | undefined
  let failedSection: 'general' | 'configuration' | undefined

  if (!isFilledValue(settings.workflowName)) {
    errors.name = 'Workflow name is required'
    firstError = errors.name
    failedSection = 'general'
  }

  const rawInitiate = settings.initiateUsing
  if (!isFilledValue(rawInitiate)) {
    const errorMsg = 'Initiate Using is required'
    if (!firstError) {
      firstError = errorMsg
      failedSection = 'configuration'
    }
  }

  const initiateType = normalizeInitiateUsing(settings.initiateUsing)
  // Document Approval starts from a document already in a folder, so it has none of its own.
  const isFolderRequired =
    !isBuiltInDocumentApproval({ name: settings.workflowName ?? undefined }) &&
    (initiateType === 'DOCUMENT' || initiateType === 'DOCUMENT_FORM')
  const isFormRequired =
    initiateType === 'FORM' || initiateType === 'DOCUMENT_FORM'

  const hasFolder = isFilledValue(settings.folder)
  const hasForm = isFilledValue(settings.form)

  if (isFolderRequired && isFormRequired && !hasFolder && !hasForm) {
    errors.folder = 'Folder is required'
    errors.form = 'Form is required'
    if (!firstError) {
      firstError = 'Folder and Form are required'
      failedSection = 'configuration'
    }
  } else {
    if (isFolderRequired && !hasFolder) {
      const errorMsg = 'Folder is required'
      errors.folder = errorMsg
      if (!firstError) {
        firstError = errorMsg
        failedSection = 'configuration'
      }
    }

    if (isFormRequired && !hasForm) {
      const errorMsg = 'Form is required'
      errors.form = errorMsg
      if (!firstError) {
        firstError = errorMsg
        failedSection = 'configuration'
      }
    }
  }

  const multiFormError =
    isFormRequired && settings.multiForm
      ? validateMultiFormSettings(settings.multiForm)
      : null
  if (multiFormError) {
    errors.multiForm = multiFormError
    if (!firstError) {
      firstError = multiFormError
      failedSection = 'configuration'
    }
  }

  return {
    errors,
    failedSection,
    firstError,
    isValid: !firstError,
  }
}

/**
 * Incomplete Agent-node configuration (no agent, unrouted outcome, missing
 * failure route, inverted thresholds, broken mapping rows). One message per
 * error, prefixed with the step's name. Warnings are not returned.
 * Only checks that need no server data run here; the panel adds form and
 * agent-output checks while it is open.
 */
export const getAgentNodeErrors = (
  nodes: Array<Pick<Node, 'data' | 'id'>>,
  edges: Array<Pick<Edge, 'id' | 'source'>>,
  summaries: Record<
    string,
    import('@/api/v6/agentBuilder').AgentVersionSummary
  > = {},
): string[] =>
  nodes
    .filter((n) => getNodeToolType(n.data as any) === NODE_TOOL_TYPE.AGENT)
    .flatMap((n) => {
      const label = String((n.data as any)?.label || 'Agent')
      return validateAgentNode(readAgentNode(n.data), {
        ruleIds: edges.filter((e) => e.source === n.id).map((e) => e.id),
        summary: summaries[n.id] ?? null,
      })
        .filter((i) => i.severity === 'error')
        .map((i) => `${label}: ${i.message}`)
    })
