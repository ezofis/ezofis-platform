import type { AxiosRequestConfig } from 'axios'
import authUserStore from '@/stores/authUserStore'
import { axiosV6 } from '../axios'
import { getV6ApiErrorMessage } from './auth'

/**
 * Admin Agent Activity report: AI agent steps (AP agent, Qualify, Quote, …) that ran in a workflow, from the
 * orchestrator's run log. GET /agent-activity/workflows, GET /agent-activity/workflows/{id}/runs.
 */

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
  /** The request stopped at this agent's step and can be run again from it (MJB_US). */
  canRetry?: boolean
  /** The document type the agent saved, e.g. INVOICE. */
  documentType?: null | string
  /** Why the step failed, as the agent saved it (e.g. the SFTP error). */
  error?: null | string
  /** The run failed, or the agent saved an error. */
  failed?: boolean
  /** FTP: the folder the file was (or was to be) uploaded to. */
  folder?: null | string
  /** The step the request went to next, e.g. "OCR Agent" or "FTP Unprocessed". */
  nextStep?: null | string
  /** How this agent's step ended in the request, e.g. SUCCEEDED or Failed. */
  outcome?: null | string
  /** The ticket's request number. */
  requestNo?: null | string
  /** The workflow step this run was, e.g. "FTP Processed". */
  workflowStep?: null | string
}

/** One step of an agent run, in order: AI steps carry their own status and time. */
export interface AgentRunStep {
  durationMs: null | number
  name: string
  status: string
  /** Why an AI step failed, e.g. "NotFoundError (gpt-4.1-nano)". */
  error?: null | string
}

export interface AgentWorkflowSummary {
  /** Built-in agents with runs; each gets its own Agent Activity tab. */
  agents: { agentName: string; runs: number }[]
  /** Agents made in Agent Builder with runs in this workflow. */
  builderAgents?: { agentName: string; runs: number }[]
  workflowId: string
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

/** Retry button: runs a stopped request again from the agent step it is waiting at. */
export const retryAgentRun = (workflowId: string, instanceId: string) =>
  request<{ jobId: string }>(
    {
      data: { instanceId },
      method: 'POST',
      url: `/agent-activity/workflows/${workflowId}/runs/retry`,
    },
    'Could not retry this request.',
  )

/** Display names for the agents' technical names; others are shown in title case. */
const AGENT_NAMES: Record<string, string> = {
  ap: 'AP agent',
  classification: 'Classification agent',
  document_intelligent: 'Document agent',
  ftl_qualifier: 'Qualify agent',
  ftl_quote_estimator: 'Quote agent',
  ftp: 'FTP agent',
  ocr: 'OCR agent',
  ramco_ocr: 'OCR agent',
  summary: 'Summary agent',
}

/** The order agents run in a workflow (classify, read, then send on); others follow alphabetically. */
const AGENT_ORDER = [
  'classification',
  'document_intelligent',
  'ocr',
  'ramco_ocr',
  'ap',
  'ftl_qualifier',
  'ftl_quote_estimator',
  'summary',
  'ftp',
]

/** Sorts agent names into the order they run, for the Agent Activity tabs. */
export const sortAgents = (names: string[]) => {
  const rank = (name: string) => {
    const index = AGENT_ORDER.indexOf(name)
    return index === -1 ? AGENT_ORDER.length : index
  }
  return [...names].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

export const agentDisplayName = (name: string) =>
  AGENT_NAMES[name] ??
  name
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(' ')
