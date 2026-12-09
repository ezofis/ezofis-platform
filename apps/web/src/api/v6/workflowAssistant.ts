import authUserStore from '@/stores/authUserStore'
import { axiosV6 } from '../axios'

/**
 * EZOFIS AI for the workflow builder (agents service, `/api/workflow-assistant`).
 * In production nginx routes this path to the agents container; locally set
 * VITE_WORKFLOW_ASSISTANT_URL to the agents service, e.g.
 * http://localhost:8010/api/workflow-assistant. Nothing is saved by these calls.
 */
const base = () =>
  (
    import.meta.env?.VITE_WORKFLOW_ASSISTANT_URL || '/workflow-assistant'
  ).replace(/\/+$/, '')

const tenantHeaders = () => {
  const store = authUserStore.getState()
  const tenantId =
    store.session?.tenantId ||
    (store.identity as { tenantId?: string } | null)?.tenantId ||
    ''
  return { 'X-Tenant-Id': tenantId }
}

export type AssistantWindow = 'bottom' | 'step' | 'top'

export interface AssistantBlock {
  type: string
  [key: string]: unknown
}

export interface AssistantReply {
  blocks: AssistantBlock[]
  etag?: string | null
  stepId?: string | null
  window: AssistantWindow
}

export const askWorkflowAssistant = async (args: {
  message: string
  stepId?: string
  window: AssistantWindow
  workflowId: number | string
  /** The builder canvas (steps, options, routes), unsaved changes included. */
  canvas?: unknown
}): Promise<AssistantReply> => {
  const { data } = await axiosV6.post<AssistantReply>(
    `${base()}/chat`,
    {
      canvas: args.canvas,
      from: args.window,
      message: args.message,
      stepId: args.stepId,
      workflowId: String(args.workflowId),
    },
    { headers: tenantHeaders() },
  )
  return data
}

export type DesignChange = Record<string, unknown> & { op: string }

const designUrl = (workflowId: number | string, path = '') =>
  `/workflows/${encodeURIComponent(String(workflowId))}/design${path}`

const pick = (c: DesignChange, keys: string[]) =>
  Object.fromEntries(keys.filter((k) => c[k] != null).map((k) => [k, c[k]]))

/** One EZOFIS AI change as the design API call that stores it. */
const requestFor = (workflowId: number | string, c: DesignChange) => {
  const id = encodeURIComponent(String(c.step_id ?? ''))
  switch (c.op) {
    case 'step_add':
      return {
        data: pick(c, [
          'type',
          'name',
          'after_step_id',
          'way_out',
          'settings',
          'assignees',
        ]),
        method: 'POST',
        url: designUrl(workflowId, '/steps'),
      }
    case 'step_update':
      return {
        data: pick(c, ['name', 'settings']),
        method: 'PATCH',
        url: designUrl(workflowId, `/steps/${id}`),
      }
    case 'step_remove':
      return {
        method: 'DELETE',
        url: designUrl(
          workflowId,
          `/steps/${id}?reconnect=${c.reconnect === false ? 'false' : 'true'}`,
        ),
      }
    case 'step_move':
      return {
        data: pick(c, ['after_step_id', 'way_out']),
        method: 'POST',
        url: designUrl(workflowId, `/steps/${id}/move`),
      }
    case 'connect':
      return {
        data: pick(c, ['from_step_id', 'way_out', 'to_step_id']),
        method: 'POST',
        url: designUrl(workflowId, '/connections'),
      }
    case 'disconnect':
      return {
        method: 'DELETE',
        url: designUrl(
          workflowId,
          `/connections/${encodeURIComponent(String(c.connection_id ?? ''))}`,
        ),
      }
    case 'assignees_set':
      return {
        data: pick(c, ['assignees', 'policy']),
        method: 'PUT',
        url: designUrl(workflowId, `/steps/${id}/assignees`),
      }
    default:
      throw new Error(`Unknown change: ${c.op}`)
  }
}

/**
 * Stores EZOFIS AI's changes through the step-level design API, one by one,
 * each with the etag the previous one returned (If-Match). A workflow changed
 * since the answer was made is refused by the API (409) and nothing more is sent.
 */
export const applyDesignChanges = async (
  workflowId: number | string,
  etag: string,
  changes: DesignChange[],
): Promise<string> => {
  let current = etag
  for (const change of changes) {
    const { data } = await axiosV6.request<{ etag?: string }>({
      ...requestFor(workflowId, change),
      headers: { ...tenantHeaders(), 'If-Match': current },
    })
    current = data?.etag || current
  }
  return current
}

/** Starts a new conversation: EZOFIS AI forgets this window's chat (for a step: that step's chat). */
export const clearWorkflowAssistant = async (args: {
  stepId?: string
  window: AssistantWindow
  workflowId: number | string
}) => {
  await axiosV6.delete(`${base()}/chat`, {
    headers: tenantHeaders(),
    params: {
      from: args.window,
      stepId: args.stepId,
      workflowId: String(args.workflowId),
    },
  })
}
