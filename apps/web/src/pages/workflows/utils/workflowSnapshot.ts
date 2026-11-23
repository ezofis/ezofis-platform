import type { Edge, Node } from '@xyflow/react'
import useWorkflowStore from '../stores/useWorkflowStore'
import { exportWorkflow } from './exportWorkflow'

/**
 * What the builder would save, as one string, to tell whether the workflow changed since it was opened or last saved: the steps
 * with their settings and places, the connections, the workflow settings, name and description. A step's drawn size (width /
 * height, measured by the canvas after it renders) is left out: it changes on its own and is not an edit. Null when the workflow
 * cannot be exported (then nothing is compared).
 */
export const workflowSnapshot = (nodes: Node[], edges: Edge[]) => {
  try {
    const { workflowDescription, workflowName } = useWorkflowStore.getState()
    return JSON.stringify(
      {
        description: workflowDescription || '',
        json: exportWorkflow(nodes, edges),
        name: workflowName || '',
      },
      function (this: Record<string, unknown>, key, value) {
        const isBlockSize =
          (key === 'width' || key === 'height') &&
          this &&
          typeof this === 'object' &&
          'left' in this &&
          'top' in this
        return isBlockSize ? undefined : value
      },
    )
  } catch {
    return null
  }
}

/** True when the workflow on the canvas differs from the one last opened or saved. False until it has loaded. */
export const hasUnsavedWorkflowChanges = (nodes: Node[], edges: Edge[]) => {
  const saved = useWorkflowStore.getState().savedSnapshot
  if (saved === null) return false
  const current = workflowSnapshot(nodes, edges)
  return current !== null && current !== saved
}
