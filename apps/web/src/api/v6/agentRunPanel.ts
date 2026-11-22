import { axiosV6 } from '../axios'

/**
 * Run panel calls (P4-10, contracts/agent-builder/run-panel-api.md): start a test run from a message, files or a real
 * ticket, read the trace of a run, the agent's run history and its test sets. Nothing here writes to a ticket.
 */
const BASE = '/agent-builder'

export interface HistoryRow {
  id: string
  isTest: boolean
  mine: boolean
  status: string
  version: null | number
  actor?: string
  finishedAt?: null | string
  outcome?: null | string
  startedAt?: null | string
  onTicket: boolean
}

export type RunSource =
  | { blobPaths: string[]; kind: 'message' | 'sample_files' }
  | {
      activityId: string
      instanceId: string
      kind: 'ticket_readonly'
      workflowId: string
    }

export interface RunView {
  narrative: TraceLine[]
  /** True when the API removed the technical side (the caller is not an admin). */
  restricted: boolean
  run: Record<string, unknown> | null
  status: string
  steps: TraceStep[]
  outcome?: null | string
  record?: Record<string, unknown> | null
}

export interface SaveCaseBody {
  inputs: Record<string, unknown>
  name: string
  expected?: Record<string, unknown> | null
  notes?: string
  testSet?: string
}

export interface StartRunBody {
  agentSlug: string
  source: RunSource
  /** The node as open in the editor; used only to resolve a ticket's inputs. */
  agentNode?: unknown
  message?: string
  overrides?: {
    nodeNote?: string
    ocr?: 'off'
    validatorSeverity?: Record<string, 'error' | 'warn'>
  }
  versionId?: string
}

export interface TestSetInfo {
  caseCount: number
  cases: Array<{ id: string; name: string; source?: null | string }>
  id: string
  name: string
}

export interface TraceLine {
  kind: string
  text: string
  tone: 'neutral' | 'success' | 'warning'
  seq?: null | number
}

/** One stored step. Everyone gets `sentence`, `kind`, `ms`, `at`; the rest only a Tenant Admin or EZOFIS staff. */
export interface TraceStep {
  kind: string
  seq: number
  at?: string
  /** Admin-only fields as they came from the API. */
  extra?: Record<string, unknown>
  ms?: number | null
  /** Present only for admins (raw JSON of the call), when the full record was read. */
  request?: unknown
  response?: unknown
  sentence?: null | string
}

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {}

const str = (v: unknown) => (v == null ? '' : String(v))

const STEP_KNOWN = new Set([
  'at',
  'kind',
  'ms',
  'request',
  'response',
  'sentence',
  'seq',
])

export const normalizeRunView = (raw: unknown): RunView => {
  const r = rec(raw)
  const run = rec(r.run)
  const record = rec(r.record)
  const trace = rec(r.trace)
  const narrative: TraceLine[] = (
    Array.isArray(trace.narrative) ? trace.narrative : []
  ).map((x) => {
    const l = rec(x)
    const tone =
      l.tone === 'success' || l.tone === 'warning' ? l.tone : 'neutral'
    return {
      kind: str(l.kind),
      seq: typeof l.seq === 'number' ? l.seq : null,
      text: str(l.text),
      tone,
    }
  })
  const steps: TraceStep[] = (
    Array.isArray(trace.steps) ? trace.steps : []
  ).map((x) => {
    const s = rec(x)
    const extra = Object.fromEntries(
      Object.entries(s).filter(([k]) => !STEP_KNOWN.has(k)),
    )
    return {
      at: s.at == null ? undefined : str(s.at),
      extra: Object.keys(extra).length ? extra : undefined,
      kind: str(s.kind),
      ms: typeof s.ms === 'number' ? s.ms : null,
      request: s.request,
      response: s.response,
      sentence: s.sentence == null ? null : str(s.sentence),
      seq: Number(s.seq) || 0,
    }
  })
  return {
    narrative,
    outcome: run.outcome == null ? null : str(run.outcome),
    record: Object.keys(record).length ? record : null,
    restricted: r.restricted === true,
    run: Object.keys(run).length ? run : null,
    status: str(run.status || record.status),
    steps,
  }
}

export const agentRunPanelApi = {
  async saveTestCase(slug: string, body: SaveCaseBody) {
    const { data } = await axiosV6.post(
      `${BASE}/agents/${encodeURIComponent(slug)}/test-cases`,
      {
        expected: body.expected ?? undefined,
        inputs: body.inputs,
        name: body.name,
        notes: body.notes || undefined,
        test_set: body.testSet || undefined,
      },
    )
    const r = rec(data)
    return {
      caseName: str(rec(r.case).name),
      created: rec(r.test_set).created === true,
      testSet: str(rec(r.test_set).name),
    }
  },

  async startRun(body: StartRunBody): Promise<{ runId: string }> {
    const { source, ...rest } = body
    const wire =
      source.kind === 'ticket_readonly'
        ? { ...rest, source }
        : {
            ...rest,
            source: { blobPaths: source.blobPaths, kind: source.kind },
          }
    const { data } = await axiosV6.post(`${BASE}/test-runs`, wire)
    return { runId: str(rec(data).runId) }
  },

  async getHistory(slug: string, limit = 20): Promise<HistoryRow[]> {
    const { data } = await axiosV6.get(
      `${BASE}/agents/${encodeURIComponent(slug)}/run-history`,
      { params: { limit } },
    )
    const list = rec(data).runs
    return (Array.isArray(list) ? list : []).map((x) => {
      const r = rec(x)
      return {
        actor: r.actor == null ? undefined : str(r.actor),
        finishedAt: r.finishedAt == null ? null : str(r.finishedAt),
        id: str(r.id),
        isTest: r.isTest === true,
        mine: r.mine === true,
        outcome: r.outcome == null ? null : str(r.outcome),
        startedAt: r.startedAt == null ? null : str(r.startedAt),
        status: str(r.status),
        version: typeof r.version === 'number' ? r.version : null,
        onTicket: r.onTicket === true,
      }
    })
  },

  async getRun(runId: string, detail: 'full' | 'summary' = 'summary') {
    const { data } = await axiosV6.get(`${BASE}/runs/${runId}`, {
      params: { detail },
    })
    return normalizeRunView(data)
  },

  async getTestSets(slug: string): Promise<TestSetInfo[]> {
    const { data } = await axiosV6.get(
      `${BASE}/agents/${encodeURIComponent(slug)}/test-sets`,
    )
    const list = rec(data).test_sets
    return (Array.isArray(list) ? list : []).map((x) => {
      const s = rec(x)
      const cases = Array.isArray(s.cases) ? s.cases : []
      return {
        caseCount: Number(s.case_count) || cases.length,
        cases: cases.map((c) => ({
          id: str(rec(c).id),
          name: str(rec(c).name),
          source: rec(c).source == null ? null : str(rec(c).source),
        })),
        id: str(s.id),
        name: str(s.name),
      }
    })
  },
}
