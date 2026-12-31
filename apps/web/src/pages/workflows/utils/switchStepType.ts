import { NODE_TOOL_TYPE } from './nodeToolTypes'

type NodeData = Record<string, unknown>

/** Gmail and Outlook are the one "Email" step. */
export const isEmailToolType = (toolType: unknown) =>
  toolType === NODE_TOOL_TYPE.GMAIL || toolType === NODE_TOOL_TYPE.OUTLOOK

/**
 * The data of a step whose type was picked again in the menu. The same type keeps its settings. Another type starts
 * fresh, like a new step: nothing of the old one stays behind in the saved JSON, where it would still run or turn
 * the step back into its old type on reopen.
 */
export const switchedNodeData = (current: NodeData, next: NodeData) => {
  const sameType =
    current.toolType === next.toolType ||
    (isEmailToolType(current.toolType) && isEmailToolType(next.toolType))
  if (sameType) return { ...current, ...next }

  // The start step stays the start step.
  return current.type === 'trigger' ? { ...next, type: 'trigger' } : next
}

/** Workflows whose Email step was switched to another type: their next save stops watching the mailboxes. */
export const emailStepRemoved = new Set<string>()
