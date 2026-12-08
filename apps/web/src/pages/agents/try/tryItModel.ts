import type { AgentRunEnvelope } from '@/api/v6/agentRuns'
import type { TryAnswer, TryErrorCode, TryInput } from '@/api/v6/agentTry'

/** One turn of a try session: what was sent and what came back. */
export interface TryTurn {
  answer: TryAnswer
  /** File names only, for the conversation bubbles. */
  fileNames: string[]
  input: TryInput
}

/**
 * Field values come from text boxes. A plain number is sent as a number
 * (so `450` matches what the agent sees on a ticket); empty boxes are left out.
 */
export const fieldsFromValues = (values: Record<string, string>) => {
  const out: Record<string, number | string> = {}
  for (const [key, raw] of Object.entries(values)) {
    const v = raw.trim()
    if (!v) continue
    out[key] = /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v
  }
  return out
}

export const hasInput = (args: {
  fields: Record<string, unknown>
  files: number
  message: string
}) =>
  Boolean(args.message.trim()) ||
  Object.keys(args.fields).length > 0 ||
  args.files > 0

/**
 * The try answer in the shape the shared result view reads. A case sent to a
 * person still shows its answer here (the tab explains the review on its own),
 * so `needs_review` renders like a finished run.
 */
export const toEnvelope = (slug: string, a: TryAnswer): AgentRunEnvelope => ({
  agent: slug,
  agent_version: a.ran.version.number,
  error: a.status === 'failed' ? a.summary : null,
  outcome:
    typeof a.output?.decision === 'string'
      ? (a.output.decision as string)
      : null,
  output: a.output,
  review: null,
  status: a.status === 'failed' ? 'failed' : 'succeeded',
  summary: a.summary,
  warnings: [],
})

export const checkCounts = (a: TryAnswer) => ({
  failed: a.checks.filter((c) => !c.ok).length,
  passed: a.checks.filter((c) => c.ok).length,
})

/** What to prefill as the expected answer: the agent's answer, or empty. */
export const expectedDraft = (a: TryAnswer) =>
  JSON.stringify(a.chat?.expected ?? a.output ?? {}, null, 2)

/** Errors that end the session: the next Run starts a new one. */
export const endsSession = (code: TryErrorCode) => code === 'session_expired'

export const formatSeconds = (ms: null | number) =>
  ms == null ? '' : (Math.round(ms / 100) / 10).toFixed(1)

/** A test case's typed fields as the text boxes show them (the reverse of `fieldsFromValues`). */
export const valuesFromFields = (fields: unknown): Record<string, string> => {
  const out: Record<string, string> = {}
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) return out
  for (const [key, v] of Object.entries(fields as Record<string, unknown>)) {
    if (v == null) continue
    out[key] = typeof v === 'object' ? JSON.stringify(v) : String(v)
  }
  return out
}

/** Field boxes to show: the agent's own inputs first, then any other field a prefilled case carries. */
export const fieldsToShow = (
  agentFields: string[],
  values: Record<string, string>,
) => [
  ...agentFields,
  ...Object.keys(values).filter((k) => !agentFields.includes(k)),
]
