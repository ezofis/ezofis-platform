import { getNodeToolType, NODE_TOOL_TYPE } from './nodeToolTypes'

const isMailStep = (toolType: unknown) => {
  const type = getNodeToolType({ toolType })
  return type === NODE_TOOL_TYPE.GMAIL || type === NODE_TOOL_TYPE.OUTLOOK
}

/**
 * Starting settings of a step that becomes a Gmail / Outlook step: junk emails are skipped. A step that already
 * was a mail step keeps its own choice, so existing workflows never start skipping emails by themselves.
 */
export default function newMailStepData(
  toolType: unknown,
  before?: { toolType?: unknown },
): { skipJunkEmails?: boolean } {
  return isMailStep(toolType) && !isMailStep(before?.toolType)
    ? { skipJunkEmails: true }
    : {}
}
