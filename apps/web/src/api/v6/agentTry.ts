import { axiosV6 } from '../axios'
import { describeRunLimits } from './agentRunLimits'

/**
 * Try it (contracts/agent-builder/evaluation-api.md, "Try it"): run the agent
 * on one input, read the answer and its checks, follow up in the same short
 * session, save a turn as a test case. A try is a test run: no workflow, no
 * ticket. The server decides every sentence shown (`ran.label`, `summary`,
 * check texts, steps); this file only reshapes the answers. The `admin` block
 * (tokens, time, run id) is sent only to a Tenant Admin or EZOFIS staff.
 */

const BASE = '/agent-builder'

export type ChatFieldType =
  | 'boolean'
  | 'choice'
  | 'date'
  | 'date_time'
  | 'long_text'
  | 'multi_choice'
  | 'number'
  | 'table'
  | 'text'
  | 'time'

/** One field of the form a chat agent fills (contracts/agent-builder/chat-api.md). */
export interface ChatFormColumn {
  id: string
  label: string
  required: boolean
  type: ChatFieldType
  options?: string[]
}

export interface ChatFormField extends ChatFormColumn {
  columns?: ChatFormColumn[]
}

/** What a chat turn filled and found, worked out by the server. */
export interface ChatView {
  /** The filled values by field label, to start a test case from. */
  expected?: Record<string, unknown>
  checks: Array<{
    id: string
    message: string
    name: string
    outcome: 'errored' | 'failed' | 'passed' | 'skipped'
  }>
  followUpsLeft: number
  matches: Array<{ field: string; options: string[] }>
  missing: Array<{ field: string; label: string }>
  notes: Array<{ source: string; text: string }>
  reply: string
  values: Record<string, unknown>
}

export interface SavedTryCase {
  caseId: string
  caseName: string
  testSet: { created: boolean; id: string; name: string }
}

export interface SaveTryCaseBody {
  name: string
  expected?: unknown
  important?: boolean
  notes?: string
  testSet?: string
  turn?: number
}

export interface TryAdmin {
  limits?: string
  model: string
  ms: null | number
  runId: string
  tokensIn: null | number
  tokensOut: null | number
  version?: number
}

export interface TryAnswer {
  checks: TryCheck[]
  expiresInMinutes: number
  followUpAllowed: boolean
  output: null | Record<string, unknown>
  ran: {
    /** The sentence to show, decided by the server. */
    label: string
    target: TryTarget
    version: { id: string; number: number; state: string }
  }
  session: string
  status: TryStatus
  steps: string[]
  summary: string
  turn: number
  /** Present only for a Tenant Admin or EZOFIS staff. */
  admin?: TryAdmin
  /** Chat agents only. */
  chat?: ChatView
}

export interface TryCheck {
  ok: boolean
  severity: 'error' | 'warning'
  text: string
}

export type TryErrorCode =
  | 'case_exists'
  | 'forbidden'
  | 'invalid'
  | 'no_draft'
  | 'no_published_version'
  | 'session_expired'
  | 'too_many_tries'
  | 'unknown'

export interface TryFile {
  blobPath: string
  name: string
}

export interface TryInput {
  fields?: Record<string, unknown>
  files?: TryFile[]
  /** Chat agents, first turn only: the form to fill. */
  form?: ChatFormField[]
  message?: string
}

/** What the agent accepts, read from the summary of its newest version. */
export interface TryInputs {
  acceptsFiles: boolean
  /** Field names the agent reads, in the order the agent lists them. */
  fields: string[]
  /** A chat agent: the test needs a form to fill. */
  chat?: boolean
  /** Raw display hints (status map) for the result view. */
  display?: Record<string, unknown>
  /** Raw output JSON Schema for the result view. */
  outputSchema?: Record<string, unknown>
  versionId?: string
}

export type TryStatus = 'done' | 'failed' | 'needs_review' | 'running'

export type TryTarget = 'draft' | 'published'

const KNOWN: TryErrorCode[] = [
  'case_exists',
  'forbidden',
  'invalid',
  'no_draft',
  'no_published_version',
  'session_expired',
  'too_many_tries',
]

export class TryError extends Error {
  code: TryErrorCode
  status: number
  constructor(code: TryErrorCode, status: number, message?: string) {
    super(message || code)
    this.code = code
    this.status = status
  }
}

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {}

const str = (v: unknown) => (v == null ? '' : String(v))

const num = (v: unknown): null | number =>
  typeof v === 'number' && Number.isFinite(v) ? v : null

/** Reads `{error}` or `{detail: {error}}` from a failed call; falls back on the HTTP status. */
export const toTryError = (e: unknown): TryError => {
  if (e instanceof TryError) return e
  const response = rec(rec(e).response)
  const status = Number(response.status) || 0
  const data = rec(response.data)
  const raw = str(data.error || rec(data.detail).error)
  const code: TryErrorCode = KNOWN.includes(raw as TryErrorCode)
    ? (raw as TryErrorCode)
    : status === 429
      ? 'too_many_tries'
      : status === 403
        ? 'forbidden'
        : 'unknown'
  return new TryError(code, status, str(data.message) || undefined)
}

const list = (v: unknown) => (Array.isArray(v) ? v.map(rec) : [])

const chatView = (raw: unknown): ChatView | undefined => {
  const c = rec(raw)
  if (!Object.keys(c).length) return undefined
  return {
    checks: list(c.checks).map((x) => ({
      id: str(x.id),
      message: str(x.message),
      name: str(x.name),
      outcome:
        x.outcome === 'passed' ||
        x.outcome === 'failed' ||
        x.outcome === 'skipped'
          ? x.outcome
          : 'errored',
    })),
    followUpsLeft: num(c.follow_ups_left ?? c.followUpsLeft) ?? 0,
    matches: list(c.matches).map((x) => ({
      field: str(x.field),
      options: list(x.options).map((o) => str(o.label)),
    })),
    missing: list(c.missing).map((x) => ({
      field: str(x.field),
      label: str(x.label),
    })),
    notes: list(c.notes).map((x) => ({
      source: str(x.source),
      text: str(x.text),
    })),
    reply: str(c.reply),
    expected: Object.keys(rec(c.expected)).length ? rec(c.expected) : undefined,
    values: rec(c.values),
  }
}

export const normalizeTryAnswer = (raw: unknown): TryAnswer => {
  const top = rec(raw)
  const t = Object.keys(rec(top.try)).length ? rec(top.try) : top
  const ran = rec(t.ran)
  const version = rec(ran.version)
  const admin = rec(t.admin)
  const status: TryStatus =
    t.status === 'failed' ||
    t.status === 'needs_review' ||
    t.status === 'running'
      ? t.status
      : 'done'
  const output = rec(t.output)
  return {
    admin: Object.keys(admin).length
      ? {
          model: str(admin.model),
          ms: num(admin.ms),
          runId: str(admin.run_id ?? admin.runId),
          tokensIn: num(admin.tokens_in ?? admin.tokensIn),
          tokensOut: num(admin.tokens_out ?? admin.tokensOut),
          ...(describeRunLimits(admin.limits) ? { limits: describeRunLimits(admin.limits) } : {}),
          ...(num(admin.version) != null ? { version: num(admin.version) as number } : {}),
        }
      : undefined,
    chat: chatView(t.chat),
    checks: (Array.isArray(t.checks) ? t.checks : []).map((c) => {
      const x = rec(c)
      return {
        ok: x.ok === true,
        severity: x.severity === 'warning' ? 'warning' : 'error',
        text: str(x.text),
      }
    }),
    expiresInMinutes: num(t.expires_in_minutes ?? t.expiresInMinutes) ?? 30,
    followUpAllowed: (t.follow_up_allowed ?? t.followUpAllowed) === true,
    output: t.output && Object.keys(output).length ? output : null,
    ran: {
      label: str(ran.label),
      target: ran.target === 'published' ? 'published' : 'draft',
      version: {
        id: str(version.id),
        number: Number(version.number) || 0,
        state: str(version.state),
      },
    },
    session: str(t.session),
    status,
    steps: (Array.isArray(t.steps) ? t.steps : []).map(str).filter(Boolean),
    summary: str(t.summary),
    turn: Number(t.turn) || 1,
  }
}

const wireInput = (input: TryInput) => {
  const out: Record<string, unknown> = {}
  const message = input.message?.trim()
  if (message) out.message = message
  if (input.fields && Object.keys(input.fields).length)
    out.fields = input.fields
  if (input.files?.length)
    out.files = input.files.map((f) => ({
      blob_path: f.blobPath,
      name: f.name,
    }))
  return out
}

const tryPath = (slug: string) =>
  `${BASE}/agents/${encodeURIComponent(slug)}/draft/try`

const call = async <T>(fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn()
  } catch (e) {
    throw toTryError(e)
  }
}

export const agentTryApi = {
  /** Ends the session. Never throws: an ended or expired session is fine. */
  async end(slug: string, session: string) {
    try {
      await axiosV6.delete(`${tryPath(slug)}/${encodeURIComponent(session)}`, {
        skipCancellation: true,
      })
      return true
    } catch {
      return false
    }
  },

  /** The session's current turn: still `running`, or its answer. */
  read(slug: string, session: string) {
    return call(async () => {
      const { data } = await axiosV6.get(
        `${tryPath(slug)}/${encodeURIComponent(session)}`,
        { skipCancellation: true },
      )
      return normalizeTryAnswer(data)
    })
  },

  saveCase(slug: string, session: string, body: SaveTryCaseBody) {
    return call(async () => {
      const { data } = await axiosV6.post(
        `${tryPath(slug)}/${encodeURIComponent(session)}/save-case`,
        {
          expected: body.expected ?? undefined,
          important: body.important || undefined,
          name: body.name,
          notes: body.notes || undefined,
          test_set: body.testSet || undefined,
          turn: body.turn,
        },
      )
      const r = rec(data)
      const set = rec(r.test_set)
      const c = rec(r.case)
      return {
        caseId: str(c.id),
        caseName: str(c.name),
        testSet: {
          created: set.created === true,
          id: str(set.id),
          name: str(set.name),
        },
      } satisfies SavedTryCase
    })
  },

  /** Turn 1 of a new session. `target` defaults to the draft on the server. */
  start(slug: string, input: TryInput, target: TryTarget = 'draft') {
    return call(async () => {
      const { data } = await axiosV6.post(tryPath(slug), {
        ...wireInput(input),
        form: input.form,
        target,
      })
      return normalizeTryAnswer(data)
    })
  },

  /** A follow-up turn in the same session (same target and version). */
  turn(slug: string, session: string, input: TryInput) {
    return call(async () => {
      const { data } = await axiosV6.post(
        `${tryPath(slug)}/${encodeURIComponent(session)}/turns`,
        wireInput(input),
      )
      return normalizeTryAnswer(data)
    })
  },

  /** Sample files for a try go through the existing `test-files` upload. */
  async uploadFiles(files: File[]): Promise<TryFile[]> {
    const form = new FormData()
    files.forEach((file) => form.append('files', file))
    const { data } = await axiosV6.post(`${BASE}/test-files`, form, {
      headers: { 'Content-Type': 'multipart/form-data' },
    })
    const list = rec(data).files
    return (Array.isArray(list) ? list : []).map((entry) => {
      const f = rec(entry)
      return {
        blobPath: str(f.blobPath ?? f.blob_path),
        name: str(f.name),
      }
    })
  },

  /**
   * What the agent accepts, from the summary of its newest version (the draft
   * head when there is one). Empty when the summary cannot be read: the tab
   * then offers only the message box.
   */
  async getInputs(slug: string): Promise<TryInputs> {
    const empty: TryInputs = { acceptsFiles: false, fields: [] }
    try {
      const { data: versions } = await axiosV6.get(
        `${BASE}/agents/${encodeURIComponent(slug)}/versions`,
      )
      const list = rec(versions).versions
      const rows = (Array.isArray(list) ? list : []).map(rec)
      const newest = rows.reduce<null | Record<string, unknown>>(
        (best, r) =>
          !best || Number(r.number) > Number(best.number) ? r : best,
        null,
      )
      const id = str(newest?.id)
      if (!id) return empty
      // Only a chat agent has chat settings; unreadable counts as not one.
      const chat = await axiosV6
        .get(`${BASE}/agents/${encodeURIComponent(slug)}/draft/sections/chat`)
        .then((r) => Boolean(rec(r.data).value))
        .catch(() => false)
      const { data } = await axiosV6.get(`${BASE}/agent-versions/${id}/summary`)
      const s = rec(rec(data).summary)
      const inputs = rec(s.inputs)
      const schema = rec(s.output_schema ?? s.outputSchema)
      return {
        acceptsFiles:
          chat ||
          Boolean(
            inputs.accepts_files ?? inputs.acceptsFiles ?? inputs.documents,
          ),
        chat,
        display: rec(s.display),
        fields: Array.isArray(inputs.fields) ? inputs.fields.map(str) : [],
        outputSchema: Object.keys(schema).length ? schema : undefined,
        versionId: id,
      }
    } catch {
      return empty
    }
  },
}

export const agentTryKeys = {
  inputs: (slug: string) => ['agent-try-inputs', slug] as const,
}
