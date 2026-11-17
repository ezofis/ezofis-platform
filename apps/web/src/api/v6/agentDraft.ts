import { axiosV6 } from '../axios'

/**
 * Draft editing of one agent (Phase 4, package P4-0), as the node panel uses it.
 * Shapes follow the plan (`PUT /agents/{slug}/draft` with `If-Match`); the
 * normalisers accept camelCase and snake_case so they also work against the
 * contract fixtures. Nothing here changes a published version: a save makes a
 * new version, which is live at once unless the tenant has the evaluation gate.
 */

const BASE = '/agent-builder'

export interface AgentDraft extends AgentDraftContent {
  /** Concurrency token to send back as If-Match. */
  etag: string
  /** Tenant has the optional evaluation gate: saves wait as drafts. */
  gated: boolean
  /** Model rewrite of the instructions is available. */
  improveAvailable: boolean
  knowledge: AgentKnowledgeDoc[]
  /** Version number that is live now. */
  liveVersion: number | null
  slug: string
  tables: AgentTableInfo[]
  /** Workflows of this tenant that use the agent. */
  usedByWorkflows: number
  version: number
}

export interface AgentDraftContent {
  instructions: string
  rules: AgentTextItem[]
  skills: AgentTextItem[]
}

export interface AgentKnowledgeDoc {
  name: string
  pages?: number
  size?: number
}

export interface AgentSaveIssue {
  message: string
  path?: string
}

export interface AgentSaveResult {
  etag: string
  /** `live` goes out at once; `draft` waits for the evaluation gate. */
  state: 'draft' | 'live'
  version: number
}

export interface AgentTableInfo {
  name: string
  rows: number
  columns?: number
}

/** One skill or one rule: a titled piece of text the agent follows. */
export interface AgentTextItem {
  body: string
  description: string
  enabled: boolean
  /** Stable key, also used as the name the agent sees. */
  id: string
  mode: AgentTextMode
  name: string
}

export type AgentTextMode = 'always' | 'example' | 'on_demand'

export class AgentConflictError extends Error {
  constructor() {
    super('conflict')
    this.name = 'AgentConflictError'
  }
}

export class AgentValidationError extends Error {
  issues: AgentSaveIssue[]
  constructor(issues: AgentSaveIssue[]) {
    super('validation')
    this.name = 'AgentValidationError'
    this.issues = issues
  }
}

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}

const pick = (obj: Record<string, unknown>, ...keys: string[]): unknown => {
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null) return obj[key]
  }
  return undefined
}

const str = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : value == null ? fallback : String(value)

const mode = (value: unknown): AgentTextMode => {
  const v = str(value).replace('-', '_')
  return v === 'on_demand' || v === 'example' ? v : 'always'
}

export const normalizeTextItems = (raw: unknown): AgentTextItem[] =>
  (Array.isArray(raw) ? raw : []).map((entry, index) => {
    const e = asRecord(entry)
    const name = str(pick(e, 'name', 'id'), `item-${index + 1}`)
    return {
      body: str(pick(e, 'body', 'text', 'content')),
      description: str(e.description),
      enabled: e.enabled !== false,
      id: str(e.id, name),
      mode: mode(e.mode),
      name,
    }
  })

const content = (r: Record<string, unknown>): AgentDraftContent => ({
  instructions: str(r.instructions),
  rules: normalizeTextItems(r.rules),
  skills: normalizeTextItems(r.skills),
})

export const normalizeDraft = (raw: unknown, slug: string): AgentDraft => {
  const r = asRecord(raw)
  const knowledge = Array.isArray(r.knowledge) ? r.knowledge : []
  const tables = Array.isArray(r.tables) ? r.tables : []
  const live = pick(r, 'liveVersion', 'live_version')
  return {
    ...content(r),
    etag: str(r.etag),
    gated: Boolean(pick(r, 'gated', 'evaluationGate')),
    improveAvailable: Boolean(pick(r, 'improveAvailable', 'improve_available')),
    knowledge: knowledge.map((k) => {
      const o = asRecord(k)
      return {
        name: str(o.name),
        pages: typeof o.pages === 'number' ? o.pages : undefined,
        size: typeof o.size === 'number' ? o.size : undefined,
      }
    }),
    liveVersion: typeof live === 'number' ? live : null,
    slug: str(r.slug, slug),
    tables: tables.map((tb) => {
      const o = asRecord(tb)
      return {
        columns: typeof o.columns === 'number' ? o.columns : undefined,
        name: str(o.name),
        rows: Number(o.rows) || 0,
      }
    }),
    usedByWorkflows:
      Number(pick(r, 'usedByWorkflows', 'used_by_workflows')) || 0,
    version: Number(r.version) || 0,
  }
}

const statusOf = (error: unknown): number =>
  Number((error as { response?: { status?: number } })?.response?.status) || 0

export const agentDraftApi = {
  async improveInstructions(slug: string, text: string): Promise<string> {
    const { data } = await axiosV6.post(
      `${BASE}/agents/${encodeURIComponent(slug)}/draft/improve-instructions`,
      { instructions: text },
    )
    return str(asRecord(data).instructions)
  },

  async rollback(slug: string, versionId: string): Promise<AgentSaveResult> {
    const { data } = await axiosV6.post(
      `${BASE}/agents/${encodeURIComponent(slug)}/rollback`,
      { versionId },
    )
    return normalizeSave(data)
  },

  async save(
    slug: string,
    etag: string,
    body: AgentDraftContent,
  ): Promise<AgentSaveResult> {
    try {
      const { data } = await axiosV6.put(
        `${BASE}/agents/${encodeURIComponent(slug)}/draft`,
        body,
        { headers: { 'If-Match': etag } },
      )
      return normalizeSave(data)
    } catch (error) {
      const status = statusOf(error)
      if (status === 409 || status === 412) throw new AgentConflictError()
      if (status === 400 || status === 422) {
        const raw = asRecord(
          (error as { response?: { data?: unknown } }).response?.data,
        ).issues
        throw new AgentValidationError(
          (Array.isArray(raw) ? raw : []).map((i) => {
            const o = asRecord(i)
            return {
              message: str(o.message, 'Not valid'),
              path: str(o.path) || undefined,
            }
          }),
        )
      }
      throw error
    }
  },

  async getDraft(slug: string): Promise<AgentDraft> {
    const { data } = await axiosV6.get(
      `${BASE}/agents/${encodeURIComponent(slug)}/draft`,
    )
    return normalizeDraft(data, slug)
  },

  async getVersion(slug: string, versionId: string) {
    const { data } = await axiosV6.get(
      `${BASE}/agents/${encodeURIComponent(slug)}/versions/${versionId}/content`,
    )
    return content(asRecord(data))
  },
}

const normalizeSave = (raw: unknown): AgentSaveResult => {
  const r = asRecord(raw)
  return {
    etag: str(r.etag),
    state: r.state === 'live' ? 'live' : 'draft',
    version: Number(r.version) || 0,
  }
}
