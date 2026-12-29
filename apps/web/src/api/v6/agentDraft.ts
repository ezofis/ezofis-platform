import { axiosV6 } from '../axios'

/**
 * Draft editing of one agent (contracts/agent-builder/draft-api.md). Bodies are
 * snake_case and pass through the .NET API unchanged. Saving is per section
 * (instructions, skills, rules); every save needs the ETag the editor read and
 * makes a new immutable version (live at once, or a draft when the tenant has
 * the evaluation gate). Nothing here changes a version that already exists.
 */

const BASE = '/agent-builder'

export interface AgentDraft extends AgentDraftContent {
  /** Concurrency token to send back with every write. */
  etag: string
  /** Tenant has the optional evaluation gate: saves wait as drafts. */
  gated: boolean
  headVersion: number
  knowledge: AgentKnowledgeDoc[]
  liveVersion: number | null
  /** The newest version is a draft that is not live. */
  pendingDraft: boolean
  /** Null when the server does not offer the setting. */
  readingLimit: AgentReadingLimit | null
  slug: string
  /** Null when there is no newer starter version. */
  starterUpdate: AgentStarterUpdate | null
  tables: AgentTableInfo[]
  /** Which workflows use the agent; null when that could not be read. */
  usedBy: AgentUsage | null
  /** Sections the editor may save. */
  writable: string[]
  /** Of the newest version. Null when the server does not say. */
  agentType?: 'chat' | 'workflow' | null
  /** Chat agents only: how many follow-up questions it may ask. */
  maxFollowUps?: null | number
}
export interface AgentDraftContent {
  instructions: string
  rules: AgentTextItem[]
  skills: AgentTextItem[]
}

export interface AgentHistoryItem {
  id: string
  live: boolean
  number: number
  state: string
  note?: string
  savedAt?: string
  savedBy?: string
}

export interface AgentItemChange {
  fields: string[]
  name: string
  bodyDiff?: string
}

/** A document or rule book the agent reads. */
export interface AgentKnowledgeDoc {
  /** Revision in use now; null until something is uploaded. */
  activeRevision: number | null
  kind: string
  name: string
}

export interface AgentListDiff {
  added: string[]
  changed: boolean
  changedItems: AgentItemChange[]
  removed: string[]
}

export interface AgentReadingLimit {
  level: string
  levels: Array<{ allowed: boolean; level: string; tokens: number }>
  tokens: number | null
}

export interface AgentSaveIssue {
  message: string
  path?: string
}

export interface AgentSaveResult {
  etag: string
  /** Live goes out at once; draft waits (see `needs`). */
  state: 'draft' | 'live'
  version: number
  /** Why a draft is not live: the evaluation gate, or fixes to the agent. */
  needs?: 'evaluation' | 'fixes'
  /** Plain messages when `needs` is `fixes`. */
  problems?: string[]
}

export type AgentSection = 'instructions' | 'rules' | 'skills'

export interface AgentStarterUpdate {
  changes: string[]
  conflicts: Array<{ path: string; shipped: string; yours: string }>
}

export interface AgentTableInfo {
  activeRevision: number | null
  kind: string
  name: string
}

/** One skill or one rule: a titled piece of text the agent follows. */
export interface AgentTextItem {
  body: string
  description: string
  enabled: boolean
  /** Local key that survives renaming; the server identifies items by name. */
  id: string
  mode: AgentTextMode
  name: string
}

export type AgentTextMode = 'always' | 'example' | 'on_demand'

export interface AgentUsage {
  count: number
  items: Array<{
    nodeName: string
    pinned: boolean
    /** Every step of this workflow on the agent; empty for a conversational form. */
    steps: AgentUsageStep[]
    workflowId: string
    workflowName: string
  }>
}

/** One step of a workflow on the agent, with the table it reads for each master (master name → saved source). */
export interface AgentUsageStep {
  /** The step's block id in the workflow; empty from an older API. */
  activityId: string
  nodeName: string
  /** The step runs this workflow's own copy of the agent. */
  ownCopy: boolean
  recordSources: Record<string, string>
}

export interface AgentVersionDiff {
  changed: boolean
  /** Unified text diff of the instruction, empty when unchanged. */
  instructions: string
  otherSectionsChanged: string[]
  rules: AgentListDiff
  skills: AgentListDiff
}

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

const asList = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : []

const str = (value: unknown, fallback = ''): string =>
  typeof value === 'string' ? value : value == null ? fallback : String(value)

const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null

const mode = (value: unknown): AgentTextMode => {
  const v = str(value).replace('-', '_')
  return v === 'on_demand' || v === 'example' ? v : 'always'
}

export const normalizeTextItems = (raw: unknown): AgentTextItem[] =>
  asList(raw).map((entry, index) => {
    const e = asRecord(entry)
    const name = str(e.name, `item-${index + 1}`)
    return {
      body: str(e.body),
      description: str(e.description),
      enabled: e.enabled !== false,
      id: `${index}:${name}`,
      mode: mode(e.mode),
      name,
    }
  })

const docs = (raw: unknown): AgentKnowledgeDoc[] =>
  asList(raw).map((entry) => {
    const e = asRecord(entry)
    return {
      activeRevision: num(e.active_revision),
      kind: str(e.kind),
      name: str(e.name),
    }
  })

const usage = (raw: unknown): AgentUsage | null => {
  if (!raw || typeof raw !== 'object') return null
  const r = asRecord(raw)
  return {
    count: Number(r.count) || 0,
    items: asList(r.items).map((entry) => {
      const e = asRecord(entry)
      return {
        nodeName: str(e.node_name),
        pinned: e.version_policy === 'pinned',
        steps: asList(e.steps).map((raw) => {
          const s = asRecord(raw)
          const sources: Record<string, string> = {}
          for (const [master, source] of Object.entries(
            asRecord(s.record_sources),
          )) {
            const value = str(source).trim()
            if (master && value) sources[master] = value
          }
          return {
            activityId: str(s.activity_id),
            nodeName: str(s.node_name),
            ownCopy: s.own_copy === true,
            recordSources: sources,
          }
        }),
        workflowId: str(e.workflow_id),
        workflowName: str(e.workflow_name),
      }
    }),
  }
}

const readingLimit = (raw: unknown): AgentReadingLimit | null => {
  const r = asRecord(raw)
  const levels = asList(r.levels).map((entry) => {
    const e = asRecord(entry)
    return {
      allowed: e.allowed === true,
      level: str(e.level),
      tokens: num(e.token_budget) ?? 0,
    }
  })
  return levels.length
    ? { level: str(r.level), levels, tokens: num(r.token_budget) }
    : null
}

const starterUpdate = (raw: unknown): AgentStarterUpdate | null => {
  const r = asRecord(raw)
  if (r.available !== true) return null
  return {
    changes: asList(r.changes).map((entry) => str(entry)),
    conflicts: asList(r.conflicts).map((entry) => {
      const e = asRecord(entry)
      return { path: str(e.path), shipped: str(e.shipped), yours: str(e.yours) }
    }),
  }
}

/** The editor view (`GET .../draft`). */
export const normalizeDraft = (raw: unknown, slug: string): AgentDraft => {
  const r = asRecord(raw)
  const sections = asRecord(r.sections)
  const head = asRecord(r.head)
  const live = asRecord(r.live)
  const save = asRecord(r.save)
  const knowledge = asRecord(sections.knowledge)
  // Rule books are listed on their own and also as documents; show each name once.
  const seen = new Set<string>()
  const allDocs = [
    ...docs(knowledge.rulebooks).map((d) => ({
      ...d,
      kind: d.kind || 'rulebook',
    })),
    ...docs(knowledge.documents),
  ].filter((d) => (seen.has(d.name) ? false : (seen.add(d.name), true)))
  return {
    agentType:
      sections.kind === 'chat' || sections.kind === 'workflow'
        ? sections.kind
        : null,
    etag: str(r.etag),
    gated: Boolean(save.evaluation_gate),
    headVersion: Number(head.number) || 0,
    instructions: str(asRecord(sections.instructions).text),
    knowledge: allDocs,
    liveVersion: num(live.number),
    maxFollowUps: sections.chat
      ? Number(asRecord(sections.chat).max_follow_ups)
      : null,
    pendingDraft: Boolean(r.pending_draft),
    readingLimit: readingLimit(sections.limits),
    rules: normalizeTextItems(sections.rules),
    skills: normalizeTextItems(sections.skills),
    slug: str(asRecord(r.agent).slug, slug),
    starterUpdate: starterUpdate(sections.starter_update),
    tables: docs(sections.tables),
    usedBy: usage(r.used_by),
    writable: asList(r.writable_sections).map(String),
  }
}

const normalizeSave = (
  raw: unknown,
): AgentSaveResult & { unchanged: boolean } => {
  const r = asRecord(raw)
  const version = asRecord(r.version)
  const blocked = asRecord(r.publish_blocked)
  const problems = asList(blocked.issues).map((i) =>
    str(asRecord(i).message, str(i)),
  )
  const needs =
    r.needs === 'fixes' || r.needs === 'evaluation' ? r.needs : undefined
  return {
    etag: str(r.etag),
    needs,
    problems: problems.length ? problems : undefined,
    state: r.outcome === 'draft' ? 'draft' : 'live',
    unchanged: r.outcome === 'unchanged',
    version: num(version.number) ?? num(r.version) ?? 0,
  }
}

const normalizeListDiff = (raw: unknown): AgentListDiff => {
  const r = asRecord(raw)
  return {
    added: asList(r.added).map((a) => str(asRecord(a).name, str(a))),
    changed: Boolean(r.changed),
    changedItems: asList(r.changed_items).map((c) => {
      const o = asRecord(c)
      return {
        bodyDiff: str(o.body_diff) || undefined,
        fields: asList(o.fields).map(String),
        name: str(o.name),
      }
    }),
    removed: asList(r.removed).map((a) => str(asRecord(a).name, str(a))),
  }
}

export const normalizeDiff = (raw: unknown): AgentVersionDiff => {
  const r = asRecord(raw)
  return {
    changed: Boolean(r.changed),
    instructions: str(asRecord(r.instructions).diff),
    otherSectionsChanged: asList(r.other_sections_changed).map(String),
    rules: normalizeListDiff(r.rules),
    skills: normalizeListDiff(r.skills),
  }
}

export const normalizeHistory = (raw: unknown): AgentHistoryItem[] =>
  asList(asRecord(raw).versions).map((entry) => {
    const v = asRecord(entry)
    return {
      id: str(v.id),
      live: Boolean(v.live),
      note: str(v.note) || undefined,
      number: Number(v.number) || 0,
      savedAt: str(v.saved_at) || undefined,
      savedBy: str(v.saved_by) || undefined,
      state: str(v.state),
    }
  })

const statusOf = (error: unknown): number =>
  Number((error as { response?: { status?: number } })?.response?.status) || 0

/** The refusal body: the .NET API sends the agents `detail` object as the body. */
const bodyOf = (error: unknown): Record<string, unknown> => {
  const data = asRecord(
    (error as { response?: { data?: unknown } })?.response?.data,
  )
  return data.detail && typeof data.detail === 'object'
    ? asRecord(data.detail)
    : data
}

const slugPath = (slug: string) =>
  `${BASE}/agents/${encodeURIComponent(slug)}/draft`

const toConflictOrValidation = (error: unknown): never => {
  const status = statusOf(error)
  const body = bodyOf(error)
  if (status === 409 && (body.error === 'stale_etag' || !body.error))
    throw new AgentConflictError()
  if (status === 422 && body.error === 'invalid') {
    throw new AgentValidationError(
      asList(body.issues).map((i) => {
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

const itemBody = (kind: 'rules' | 'skills', i: AgentTextItem) => ({
  body: i.body,
  description: i.description,
  mode: i.mode,
  name: i.name.trim(),
  ...(kind === 'skills' ? { enabled: i.enabled } : {}),
})

export const sectionValue = (
  section: AgentSection,
  content: AgentDraftContent,
): unknown =>
  section === 'instructions'
    ? content.instructions
    : content[section].map((i) => itemBody(section, i))

export const agentDraftApi = {
  async rollback(
    slug: string,
    version: number,
    etag: string,
    discardPendingDraft: boolean,
  ): Promise<AgentSaveResult> {
    try {
      const { data } = await axiosV6.post(`${slugPath(slug)}/rollback`, {
        discard_pending_draft: discardPendingDraft,
        etag,
        version,
      })
      return normalizeSave({ ...asRecord(data), outcome: 'published' })
    } catch (error) {
      return toConflictOrValidation(error)
    }
  },

  /** Saves one section. `unchanged` means the server found nothing to write. */
  async saveSection(
    slug: string,
    section:
      | AgentSection
      | 'chat'
      | 'data_tables'
      | 'kind'
      | 'limits'
      | 'output'
      | 'starter_update',
    value: unknown,
    etag: string,
  ): Promise<AgentSaveResult & { unchanged: boolean }> {
    try {
      const { data } = await axiosV6.put(
        `${slugPath(slug)}/sections/${section}`,
        {
          etag,
          value,
        },
      )
      return normalizeSave(data)
    } catch (error) {
      return toConflictOrValidation(error)
    }
  },

  async getDiff(slug: string, from: number, to?: number) {
    const { data } = await axiosV6.get(`${slugPath(slug)}/diff`, {
      params: { from, ...(to ? { to } : {}) },
    })
    return normalizeDiff(data)
  },

  async getDraft(slug: string): Promise<AgentDraft> {
    const { data } = await axiosV6.get(slugPath(slug))
    return normalizeDraft(data, slug)
  },

  async getHistory(slug: string): Promise<AgentHistoryItem[]> {
    const { data } = await axiosV6.get(`${slugPath(slug)}/history`)
    return normalizeHistory(data)
  },

  /** Sets which table one workflow step on this agent reads for each master. Only that step of that workflow changes. */
  async setStepTables(
    slug: string,
    workflowId: string,
    activityId: string,
    recordSources: Record<string, string>,
  ): Promise<void> {
    await axiosV6.put(
      `${BASE}/agents/${encodeURIComponent(slug)}/workflows/${encodeURIComponent(workflowId)}/steps/${encodeURIComponent(activityId)}/record-sources`,
      { record_sources: recordSources },
    )
  },
}
