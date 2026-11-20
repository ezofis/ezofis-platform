import type { AxiosRequestConfig } from 'axios'
import authUserStore from '@/stores/authUserStore'
import { axiosV6 } from '../axios'
import { getV6ApiErrorMessage } from './auth'

/**
 * Admin Agent Activity report: AI agent steps (AP agent, Qualify, Quote, …) that ran in a workflow, from the
 * orchestrator's run log. GET /agent-activity/workflows, GET /agent-activity/workflows/{id}/runs.
 */

export interface AgentWorkflowSummary {
  agents: { agentName: string; runs: number }[]
  workflowId: string
}

/** One step of an agent run, in order: AI steps carry their own status and time. */
export interface AgentRunStep {
  durationMs: null | number
  name: string
  status: string
}

export interface AgentRunItem {
  agentName: string
  durationMs: null | number
  errorType: null | string
  finishedAtUtc: null | string
  id: string
  instanceId: null | string
  startedAtUtc: string
  status: string
  steps: AgentRunStep[]
}

const tenantId = () => {
  const store = authUserStore.getState()
  return (
    store.session?.tenantId ||
    (store.identity as null | { tenantId?: string })?.tenantId ||
    ''
  )
}

const request = async <T>(
  config: AxiosRequestConfig,
  fallback: string,
): Promise<T> => {
  const tid = tenantId()
  try {
    const { data } = await axiosV6({
      ...config,
      headers: tid ? { 'X-Tenant-Id': tid } : undefined,
      skipCancellation: true,
    })
    return data as T
  } catch (error) {
    const data = (error as { response?: { data?: unknown } })?.response?.data
    throw new Error(getV6ApiErrorMessage(data, fallback))
  }
}

export const listAgentWorkflows = () =>
  request<AgentWorkflowSummary[]>(
    { method: 'GET', url: '/agent-activity/workflows' },
    'Could not load the agent activity.',
  )

export const listAgentRuns = (
  workflowId: string,
  agent: string,
  fromUtc: string,
  toUtc: string,
) =>
  request<AgentRunItem[]>(
    {
      method: 'GET',
      params: { agent, fromUtc, toUtc },
      url: `/agent-activity/workflows/${workflowId}/runs`,
    },
    'Could not load the agent runs.',
  )

/** Display names for the agents' technical names; others are shown in title case. */
const AGENT_NAMES: Record<string, string> = {
  ap: 'AP agent',
  classification: 'Classification agent',
  document_intelligent: 'Document agent',
  ftl_qualifier: 'Qualify agent',
  ftl_quote_estimator: 'Quote agent',
  ocr: 'OCR agent',
  summary: 'Summary agent',
}

export const agentDisplayName = (name: string) =>
  AGENT_NAMES[name] ??
  name
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ')
