import type { AgentVersionItem } from '@/api/v6/agentBuilder'
import type { RunView, TraceLine, TraceStep } from '@/api/v6/agentRunPanel'

/** Pure helpers of the Run tab (P4-10): no React, no API calls. */

export const TERMINAL_STATUSES = new Set([
  'succeeded',
  'failed',
  'review',
  'cancelled',
])

export const isTerminalStatus = (status: string) =>
  TERMINAL_STATUSES.has(status)

// ------------------------------------------------------------------------------------------------ versions

export type VersionChoice = {
  id: string
  /** `draft`: the newest saved version (a pending draft when the tenant's evaluation gate is on). `published`: what tickets use. */
  key: 'draft' | 'published'
  number: number
}

/**
 * The two versions a builder can run: the newest saved one ("draft") and the published one. When the newest saved version IS the published one
 * (Save = live) only one choice is returned, called published.
 */
export const versionChoices = (
  versions: AgentVersionItem[],
): VersionChoice[] => {
  const valid = versions.filter((v) => v.id && v.number > 0)
  const newest = [...valid].sort((a, b) => b.number - a.number)[0]
  const published = valid
    .filter((v) => v.state === 'published')
    .sort((a, b) => b.number - a.number)[0]
  const out: VersionChoice[] = []
  if (newest && newest.state === 'draft')
    out.push({ id: newest.id, key: 'draft', number: newest.number })
  if (published)
    out.push({ id: published.id, key: 'published', number: published.number })
  if (out.length === 0 && newest)
    out.push({ id: newest.id, key: 'draft', number: newest.number })
  return out
}

// ------------------------------------------------------------------------------------------------ ticket reference

export type TicketRef = { instanceId: string; workflowId: string }

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * A ticket from what a builder pastes: the address of the ticket in the browser (`...?workflowId=...&processId=...`) or just the ticket's id
 * (the open workflow is then used). Returns null when no ticket can be read from it.
 */
export const parseTicketRef = (
  text: string,
  openWorkflowId?: null | number | string,
): null | TicketRef => {
  const value = text.trim()
  if (!value) return null
  if (GUID.test(value)) {
    const wf = openWorkflowId == null ? '' : String(openWorkflowId)
    return GUID.test(wf) ? { instanceId: value, workflowId: wf } : null
  }
  const query = value.includes('?')
    ? value.slice(value.indexOf('?') + 1)
    : value
  const params = new URLSearchParams(query.replace(/#.*$/, ''))
  const workflowId = params.get('workflowId') || ''
  const instanceId = params.get('processId') || params.get('instanceId') || ''
  return GUID.test(workflowId) && GUID.test(instanceId)
    ? { instanceId, workflowId }
    : null
}

// ------------------------------------------------------------------------------------------------ trace

export type TraceItem = {
  index: number
  kind: string
  /** The stored step behind the sentence, when there is one (the final lines have none). */
  step?: TraceStep
  text: string
  tone: TraceLine['tone']
}

/**
 * One row per plain sentence, in order. The API writes the sentences (`trace.narrative`, and `sentence` on each step); this only lines them up
 * with the stored step they came from so an admin can open its raw detail. Without a narrative the steps' own sentences are used.
 */
export const traceItems = (
  view: Pick<RunView, 'narrative' | 'steps'>,
): TraceItem[] => {
  const bySeq = new Map(view.steps.map((s) => [s.seq, s]))
  if (view.narrative.length > 0)
    return view.narrative
      .filter((l) => l.text)
      .map((l, index) => ({
        index,
        kind: l.kind,
        step: l.seq == null ? undefined : bySeq.get(l.seq),
        text: l.text,
        tone: l.tone,
      }))
  return view.steps
    .filter((s) => s.sentence)
    .map((s, index) => ({
      index,
      kind: s.kind,
      step: s,
      text: s.sentence as string,
      tone: 'neutral' as const,
    }))
}

/** True when the API sent anything beyond the plain sentence for this step: only then is there a detail to expand. */
export const hasTechnicalDetail = (step?: TraceStep) =>
  Boolean(step && (step.request || step.response || step.extra))

export type TraceSummary = { steps: number; warnings: number }

export const summariseTrace = (items: TraceItem[]): TraceSummary => ({
  steps: items.length,
  warnings: items.filter((i) => i.tone === 'warning').length,
})

// ------------------------------------------------------------------------------------------------ test case

/** The input of a saved test case: only what was run, never a file's bytes. */
export const caseInputs = (args: {
  files: Array<{ blobPath?: string; name: string }>
  message?: string
  ticket?: { activityId: string } & TicketRef
}): Record<string, unknown> => {
  const out: Record<string, unknown> = {}
  if (args.message?.trim()) out.message = args.message.trim()
  if (args.files.length)
    out.files = args.files.map((f) => ({
      name: f.name,
      ...(f.blobPath ? { blob_path: f.blobPath } : {}),
    }))
  if (args.ticket)
    out.ticket = {
      activity_id: args.ticket.activityId,
      instance_id: args.ticket.instanceId,
      workflow_id: args.ticket.workflowId,
    }
  return out
}

export type ExpectedParse =
  { ok: false } | { ok: true; value: Record<string, unknown> }

/** The expected output as the builder edited it: JSON text that must be an object. */
export const parseExpected = (text: string): ExpectedParse => {
  try {
    const v: unknown = JSON.parse(text)
    return v && typeof v === 'object' && !Array.isArray(v)
      ? { ok: true, value: v as Record<string, unknown> }
      : { ok: false }
  } catch {
    return { ok: false }
  }
}

/** A default name for a saved case: the first words of the message, the first file, or the ticket. */
export const defaultCaseName = (args: {
  files: string[]
  message?: string
  ticket?: boolean
}) => {
  const msg = (args.message || '').trim().replace(/\s+/g, ' ')
  if (msg) return msg.length > 40 ? `${msg.slice(0, 39)}…` : msg
  if (args.files[0]) return args.files[0].slice(0, 60)
  return args.ticket ? 'Ticket' : 'Test case'
}
