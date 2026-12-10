import type { Edge, Node } from '@xyflow/react'
import { useLingui } from '@lingui/react/macro'
import useWorkflowStore from '../../stores/useWorkflowStore'
import { readAgentNode, validateAgentNode } from '../../utils/agentNode'
import { getNodeToolType, NODE_TOOL_TYPE } from '../../utils/nodeToolTypes'
import {
  getReprocessStageOptions,
  type ReprocessSettings,
} from '../../utils/reprocess'
import { countStepIssues } from '../../utils/stepIssues'
import { isFilledValue } from '../../utils/validateWorkflowSettings'
import {
  getHumanTaskIssues,
  type HumanTaskIssueCode,
} from '../settings/manual-user/humanTaskIssues'

/** One change the Ask AI fix answer proposes: a setting, its value now, and the suggested value. */
export interface StepFix {
  next: string
  old: string
  setting: string
}

/**
 * The fixes Ask AI shows for a step, one per thing the canvas counts as "to
 * fix" (same checks as countStepIssues). The suggested values are sample
 * answers: Ask AI is UI only, so applying them changes nothing.
 */
export default function useStepFixes() {
  const { t } = useLingui()
  const hasFolder = useWorkflowStore((s) => isFilledValue(s.folder))

  return (
    node: Node,
    nodes: Node[],
    edges: Pick<Edge, 'id' | 'source' | 'target'>[],
    nextStepName: string,
  ): StepFix[] => {
    const data = (node.data || {}) as Record<string, unknown>
    const toolType = getNodeToolType(data)
    const outgoing = edges.filter((e) => e.source === node.id)
    const notSet = t`Not set`
    const pick = t`You choose in the step`
    const route: StepFix = {
      next: nextStepName ? t`Go to ${nextStepName}` : pick,
      old: t`Not connected`,
      setting: t`Next step`,
    }

    if (
      toolType === NODE_TOOL_TYPE.MANUAL_USER ||
      toolType === NODE_TOOL_TYPE.FORM_SUBMISSION
    ) {
      const isStart = toolType === NODE_TOOL_TYPE.FORM_SUBMISSION
      const byCode: Record<HumanTaskIssueCode, StepFix> = {
        actedActivityMissing: {
          next: pick,
          old: notSet,
          setting: t`Who acted on an earlier step`,
        },
        dynamicUserField: {
          next: pick,
          old: t`Not usable`,
          setting: t`Email field for the person`,
        },
        groupsMissing: { next: pick, old: t`No groups`, setting: t`Groups` },
        masterColumnMissing: {
          next: pick,
          old: notSet,
          setting: t`Master table column`,
        },
        noAssignee: isStart
          ? {
              next: t`Any signed-in user`,
              old: t`Nobody`,
              setting: t`Who starts it`,
            }
          : {
              next: t`The requester's manager`,
              old: t`Nobody`,
              setting: t`Who gets it`,
            },
        noRoutes: route,
        pdfTemplateInvalid: {
          next: t`Default template`,
          old: t`Not valid`,
          setting: t`PDF template`,
        },
        sla: { next: pick, old: t`Not valid`, setting: t`Deadline` },
        subWorkflowMissing: {
          next: pick,
          old: notSet,
          setting: t`Workflow to start`,
        },
        usersMissing: { next: pick, old: t`No people`, setting: t`People` },
      }
      return getHumanTaskIssues({
        data,
        outgoingRouteCount: outgoing.length,
        slaError: null,
        usesPdfTemplate: toolType === NODE_TOOL_TYPE.MANUAL_USER,
      }).map((i) => byCode[i.code])
    }

    if (toolType === NODE_TOOL_TYPE.END) {
      const reprocess = data.reprocess as ReprocessSettings | undefined
      if (!reprocess?.enabled) return []
      const stageIds = getReprocessStageOptions(nodes).map((o) => String(o.id))
      const fixes: StepFix[] = []
      if (
        reprocess.audience === 'stages' &&
        !(reprocess.audienceStageIds || []).some((id) => stageIds.includes(id))
      )
        fixes.push({
          next: t`Everyone involved`,
          old: t`No steps picked`,
          setting: t`Who sees the Re-initiate button`,
        })
      if (
        reprocess.targetBlockId &&
        !stageIds.includes(String(reprocess.targetBlockId))
      )
        fixes.push({
          next: t`The start`,
          old: t`A removed step`,
          setting: t`Send it back to`,
        })
      return fixes
    }

    if (toolType === NODE_TOOL_TYPE.AGENT) {
      return validateAgentNode(readAgentNode(data), {
        ruleIds: outgoing.map((e) => e.id),
        summary: null,
      })
        .filter((i) => i.severity === 'error')
        .map((i) => ({ next: pick, old: notSet, setting: i.message }))
    }

    if (toolType === NODE_TOOL_TYPE.DOCUMENT_GENERATE_AGENT) {
      const fixes: StepFix[] = outgoing.length === 0 ? [route] : []
      if (!hasFolder)
        fixes.push({
          next: t`Pick it in Workflow settings`,
          old: notSet,
          setting: t`Folder for the generated PDF`,
        })
      return fixes
    }

    // Other steps: the missing route, plus any other count as generic rows.
    const count = countStepIssues(node, nodes, edges, { hasFolder })
    const fixes: StepFix[] = outgoing.length === 0 ? [route] : []
    while (fixes.length < count)
      fixes.push({ next: pick, old: notSet, setting: t`A required setting` })
    return fixes
  }
}
