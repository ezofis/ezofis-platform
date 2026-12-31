import type { Edge, Node } from '@xyflow/react'
import { isSubWorkflowIdSet } from '@/features/sub-workflow/utils/blockSettings'
import { getHumanTaskIssues } from '../components/settings/manual-user/humanTaskIssues'
import { readAgentNode, validateAgentNode } from './agentNode'
import { classificationIssues, readClassification } from './classificationNode'
import { getNodeToolType, NODE_TOOL_TYPE } from './nodeToolTypes'
import { promptAgentIssues, readPromptAgent } from './promptAgentNode'
import { getReprocessStageOptions, type ReprocessSettings } from './reprocess'

/** Workflow-level settings some step checks need. */
export interface StepIssueContext {
  /** Workflow settings › Folder is set. Unknown (undefined) counts nothing. */
  hasFolder?: boolean
  /** A Gmail / Outlook step watches a mailbox. Unknown (still loading, or not saved yet) counts nothing. */
  hasMailbox?: boolean
}

/** The Email step lets users connect their own mailbox, so the admin need not add one. */
export const usersConnectMailboxes = (data: unknown) => {
  const { mailboxAccess } = (data || {}) as { mailboxAccess?: unknown }
  return mailboxAccess === 'all' || mailboxAccess === 'selected'
}

/** Upload or mailbox connection is limited to picked people, and nobody is picked, so no one can use it. */
export const startAccessNeedsPeople = (data: unknown) => {
  const { mailboxAccess, selectedUsers, uploadAccess } = (data || {}) as {
    mailboxAccess?: unknown
    selectedUsers?: unknown
    uploadAccess?: unknown
  }
  return (
    (mailboxAccess === 'selected' || uploadAccess === 'selected') &&
    !(Array.isArray(selectedUsers) && selectedUsers.length > 0)
  )
}

/** What kind of step a node is, as the canvas names it under the step's name. */
export type StepKind =
  | 'agent'
  | 'condition'
  | 'datasync'
  | 'connector'
  | 'email'
  | 'end'
  | 'files'
  | 'human'
  | 'message'
  | 'start'

/**
 * The AP Agent's checks, the same ones its panel shows: weights that don't
 * add up to 100%, a Partial match score not below Approved, and no route.
 */
export function countApAgentIssues(
  data: Record<string, unknown>,
  routeCount: number,
): number {
  const weights = Array.isArray(data.weights)
    ? (data.weights as { value?: unknown }[])
    : []
  const total = weights.reduce((sum, w) => sum + (Number(w.value) || 0), 0)
  const thresholds = (data.thresholds || {}) as {
    approved?: number
    partial?: number
  }
  const approved = thresholds.approved ?? 90
  const partial = thresholds.partial ?? 60
  let count = 0
  if (weights.length > 0 && total !== 100) count += 1
  if (partial >= approved) count += 1
  if (routeCount === 0) count += 1
  return count
}

/**
 * How many things on a step still need setting, for the "to fix" badge on the
 * canvas. Uses the same checks as the step's panel where one exists; steps
 * without a check count none.
 */
export function countStepIssues(
  node: Pick<Node, 'data' | 'id'>,
  nodes: Pick<Node, 'data' | 'id'>[],
  edges: (Pick<Edge, 'id' | 'source'> & { target?: string })[],
  context: StepIssueContext = {},
): number {
  const data = (node.data || {}) as Record<string, unknown>
  const toolType = getNodeToolType(data)
  const outgoing = edges.filter((e) => e.source === node.id)

  if (
    toolType === NODE_TOOL_TYPE.MANUAL_USER ||
    toolType === NODE_TOOL_TYPE.FORM_SUBMISSION
  ) {
    return getHumanTaskIssues({
      data,
      outgoingRouteCount: outgoing.length,
      slaError: null,
      usesPdfTemplate: toolType === NODE_TOOL_TYPE.MANUAL_USER,
    }).length
  }

  if (toolType === NODE_TOOL_TYPE.END) {
    const reprocess = data.reprocess as ReprocessSettings | undefined
    if (!reprocess?.enabled) return 0
    const stageIds = getReprocessStageOptions(nodes).map((o) => String(o.id))
    let count = 0
    if (
      reprocess.audience === 'stages' &&
      !(reprocess.audienceStageIds || []).some((id) => stageIds.includes(id))
    )
      count += 1
    if (
      reprocess.targetBlockId &&
      !stageIds.includes(String(reprocess.targetBlockId))
    )
      count += 1
    return count
  }

  if (
    toolType === NODE_TOOL_TYPE.GMAIL ||
    toolType === NODE_TOOL_TYPE.OUTLOOK
  ) {
    // Where users connect their own mailbox, the admin need not add one.
    const needsMailbox = !usersConnectMailboxes(node.data)
    return (
      (outgoing.length === 0 ? 1 : 0) +
      (needsMailbox && context.hasMailbox === false ? 1 : 0) +
      (startAccessNeedsPeople(node.data) ? 1 : 0)
    )
  }

  if (toolType === NODE_TOOL_TYPE.AGENT) {
    return validateAgentNode(readAgentNode(data), {
      ruleIds: outgoing.map((e) => e.id),
      summary: null,
    }).filter((i) => i.severity === 'error').length
  }

  if (toolType === NODE_TOOL_TYPE.AP_AGENT) {
    return countApAgentIssues(data, outgoing.length)
  }

  if (toolType === NODE_TOOL_TYPE.DOCUMENT_CLASSIFICATION)
    return classificationIssues(readClassification(data), outgoing).length

  if (toolType === NODE_TOOL_TYPE.PROMPT_AGENT)
    return promptAgentIssues(readPromptAgent(data), outgoing).length

  // File steps (FTP, Google Drive, OneDrive): a connection, a folder and a route.
  if (
    toolType === NODE_TOOL_TYPE.FTP_AGENT ||
    toolType === NODE_TOOL_TYPE.GOOGLE_DRIVE ||
    toolType === NODE_TOOL_TYPE.ONEDRIVE
  ) {
    return (
      (hasFileConnection(data) ? 0 : 1) +
      (String(data.path || '').trim() ? 0 : 1) +
      (outgoing.length === 0 ? 1 : 0)
    )
  }

  // The Document Generator saves its PDF in the workflow's folder.
  if (toolType === NODE_TOOL_TYPE.DOCUMENT_GENERATE_AGENT) {
    return (
      (outgoing.length === 0 ? 1 : 0) + (context.hasFolder === false ? 1 : 0)
    )
  }

  // Steps in the section-tabs panel: the panel flags a missing route.
  if (
    toolType === NODE_TOOL_TYPE.CONDITION ||
    toolType === NODE_TOOL_TYPE.DATA_SYNC ||
    toolType === NODE_TOOL_TYPE.SLACK ||
    toolType === NODE_TOOL_TYPE.TEAMS ||
    toolType === NODE_TOOL_TYPE.CLASSIFICATION_AGENT ||
    toolType === NODE_TOOL_TYPE.KYC_AGENT ||
    toolType === NODE_TOOL_TYPE.OCR_AGENT ||
    toolType === NODE_TOOL_TYPE.PROCUREMENT_AGENT ||
    toolType === NODE_TOOL_TYPE.QUALIFY_AGENT ||
    toolType === NODE_TOOL_TYPE.QUOTE_AGENT
  ) {
    return outgoing.length === 0 ? 1 : 0
  }

  if (toolType === NODE_TOOL_TYPE.WORKFLOW_CONNECTOR) {
    // The request moves on without waiting, so it needs a route too.
    return (
      (isSubWorkflowIdSet(data.subWorkflowId) ? 0 : 1) +
      (outgoing.length === 0 ? 1 : 0)
    )
  }

  return 0
}

export function getStepKind(
  data: Record<string, unknown> | undefined,
): null | StepKind {
  const toolType = getNodeToolType(data)
  switch (toolType) {
    case NODE_TOOL_TYPE.MANUAL_USER:
      return 'human'
    case NODE_TOOL_TYPE.FORM_SUBMISSION:
      return 'start'
    case NODE_TOOL_TYPE.END:
      return 'end'
    case NODE_TOOL_TYPE.GMAIL:
    case NODE_TOOL_TYPE.OUTLOOK:
      return 'email'
    case NODE_TOOL_TYPE.SLACK:
    case NODE_TOOL_TYPE.TEAMS:
      return 'message'
    case NODE_TOOL_TYPE.DATA_SYNC:
      return 'datasync'
    case NODE_TOOL_TYPE.FTP_AGENT:
    case NODE_TOOL_TYPE.GOOGLE_DRIVE:
    case NODE_TOOL_TYPE.ONEDRIVE:
      return 'files'
    case NODE_TOOL_TYPE.CONDITION:
      return 'condition'
    case NODE_TOOL_TYPE.WORKFLOW_CONNECTOR:
      return 'connector'
    case NODE_TOOL_TYPE.AGENT:
    case NODE_TOOL_TYPE.AP_AGENT:
    case NODE_TOOL_TYPE.CLASSIFICATION_AGENT:
    case NODE_TOOL_TYPE.DOCUMENT_CLASSIFICATION:
    case NODE_TOOL_TYPE.DOCUMENT_GENERATE_AGENT:
    case NODE_TOOL_TYPE.KYC_AGENT:
    case NODE_TOOL_TYPE.OCR_AGENT:
    case NODE_TOOL_TYPE.PROCUREMENT_AGENT:
    case NODE_TOOL_TYPE.QUALIFY_AGENT:
    case NODE_TOOL_TYPE.QUOTE_AGENT:
      return 'agent'
    default:
      return null
  }
}

/** Whether a Google Drive / OneDrive step has its (required) connection. */
export function hasFileConnection(data: Record<string, unknown>): boolean {
  return Boolean(data.connection || data.connectorId)
}
