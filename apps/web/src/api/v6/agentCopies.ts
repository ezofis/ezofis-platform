import { axiosV6 } from '../axios'

/**
 * Edit scope of an agent step (contracts/agent-builder/workflow-copy-api.md): "this workflow only" is an own copy of the agent,
 * kept per (shared agent, workflow). The browser only talks to the .NET API.
 */

const BASE = '/agent-builder'

export interface AgentCopy {
  /** The shared agent's live version this copy was made from or last updated to. */
  basedOnVersion: number
  baseName: string
  baseSlug: string
  copyLiveVersion: null | number
  copyName: string
  copySlug: string
  sharedLiveVersion: null | number
  state: 'active' | 'archived'
  /** The shared agent has a newer live version than the copy is based on. */
  updateAvailable: boolean
  workflowId: string
}

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' ? (value as Record<string, unknown>) : {}

const text = (value: unknown) => (typeof value === 'string' ? value : '')

const count = (value: unknown): null | number =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

export const normalizeCopy = (raw: unknown): AgentCopy => {
  const r = record(raw)
  return {
    basedOnVersion: count(r.basedOnVersion) ?? 0,
    baseName: text(r.baseName) || text(r.baseSlug),
    baseSlug: text(r.baseSlug),
    copyLiveVersion: count(r.copyLiveVersion),
    copyName: text(r.copyName) || text(r.copySlug),
    copySlug: text(r.copySlug),
    sharedLiveVersion: count(r.sharedLiveVersion),
    state: r.state === 'archived' ? 'archived' : 'active',
    updateAvailable: r.updateAvailable === true,
    workflowId: text(r.workflowId),
  }
}

export const agentCopiesApi = {
  /** Retire the copy (the step goes back to the shared agent). Archived, never deleted. */
  async archive(copySlug: string): Promise<AgentCopy> {
    const { data } = await axiosV6.post(
      `${BASE}/workflow-copies/${encodeURIComponent(copySlug)}/archive`,
      {},
    )
    return normalizeCopy(data)
  },

  /** Make (or return) the workflow's own copy of the shared agent. */
  async create(baseSlug: string, workflowId: string): Promise<AgentCopy> {
    const { data } = await axiosV6.post(
      `${BASE}/agents/${encodeURIComponent(baseSlug)}/workflow-copies`,
      { workflowId },
    )
    return normalizeCopy(data)
  },

  /** One copy by its own slug; null when the slug is not a copy. */
  async get(copySlug: string): Promise<AgentCopy | null> {
    try {
      const { data } = await axiosV6.get(
        `${BASE}/workflow-copies/${encodeURIComponent(copySlug)}`,
      )
      return normalizeCopy(data)
    } catch (error) {
      if (
        (error as { response?: { status?: number } })?.response?.status === 404
      )
        return null
      throw error
    }
  },

  /** The active copies of a shared agent, one per workflow that changed it for itself. */
  async list(baseSlug: string): Promise<AgentCopy[]> {
    const { data } = await axiosV6.get(
      `${BASE}/agents/${encodeURIComponent(baseSlug)}/workflow-copies`,
    )
    const rows = Array.isArray(record(data).copies) ? record(data).copies : []
    return (rows as unknown[])
      .map(normalizeCopy)
      .filter((c) => c.state === 'active' && c.copySlug)
  },

  /** Admin or EZOFIS staff: the copy becomes a new live version of the shared agent for every workflow. */
  async promote(copySlug: string, note?: string): Promise<AgentCopy> {
    const { data } = await axiosV6.post(
      `${BASE}/workflow-copies/${encodeURIComponent(copySlug)}/promote`,
      { note: note || null },
    )
    return normalizeCopy(data)
  },

  /** The shared agent's live version becomes a draft on the copy. */
  async updateFromShared(copySlug: string): Promise<AgentCopy> {
    const { data } = await axiosV6.post(
      `${BASE}/workflow-copies/${encodeURIComponent(copySlug)}/update-from-shared`,
      {},
    )
    return normalizeCopy(data)
  },
}
