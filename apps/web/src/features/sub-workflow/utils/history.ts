import type { SubWorkflowHistoryRow } from '../types'

export interface ConnectorHistoryEntry {
  stage: string
  subWorkflowHistory: SubWorkflowHistoryRow[]
}

interface HistoryLike {
  processedOn?: unknown
  receivedOn?: unknown
  stage?: string
  status?: string
  subWorkflowHistory?: unknown
  title?: string
}

const norm = (value?: string) =>
  String(value || '')
    .trim()
    .toLowerCase()

const timeOf = (value: unknown): number | null => {
  if (value === undefined || value === null || value === '') return null
  const ms = new Date(value as string).getTime()
  return Number.isNaN(ms) ? null : ms
}

/** When the request reached a row's step (falls back to when it was acted on). */
const rowTime = (row: HistoryLike) =>
  timeOf(row.receivedOn) ?? timeOf(row.processedOn)

/**
 * Where an extra connector row goes: right after the last step the request
 * had reached when the sub-ticket started (the Workflow Connector step), so
 * the steps that came later — and the current stage — stay below it. Works
 * for oldest-first and newest-first lists; without dates it goes at the end.
 */
const connectorInsertIndex = (
  rows: HistoryLike[],
  startedAt: number | null,
) => {
  if (startedAt === null) return rows.length
  const times = rows.map(rowTime)
  const known = times.filter((v): v is number => v !== null)
  const newestFirst = known.length > 1 && known[0] > known[known.length - 1]
  if (newestFirst) {
    const i = times.findIndex((v) => v !== null && v <= startedAt)
    return i < 0 ? rows.length : i
  }
  let index = -1
  times.forEach((v, i) => {
    if (v !== null && v <= startedAt) index = i
  })
  return index < 0 ? rows.length : index + 1
}

/** Child steps a history row carries, or [] when it isn't a connector stage. */
export const getConnectorSteps = (row: HistoryLike): SubWorkflowHistoryRow[] =>
  Array.isArray(row.subWorkflowHistory)
    ? (row.subWorkflowHistory as SubWorkflowHistoryRow[])
    : []

/** True once the child request's own history has reached its Completed step. */
export const isConnectorFinished = (
  steps: SubWorkflowHistoryRow[],
): boolean => {
  const last = steps.at(-1)
  if (!last) return false
  return [last.stage, last.title, last.status].some((v) =>
    norm(v).includes('complet'),
  )
}

/**
 * Attaches connector entries (child request steps) to a request's history:
 * onto the row whose stage/title matches, otherwise as an extra
 * "connector" row placed by time, under the step that started it. Rows that already carry
 * `subWorkflowHistory` (live V5-style history) are left as they are.
 */
export const attachConnectorHistory = <T extends HistoryLike>(
  rows: T[],
  entries: ConnectorHistoryEntry[] | undefined,
): T[] => {
  if (!entries || entries.length === 0) return rows
  const result = rows.map((row) => ({ ...row }))
  for (const entry of entries) {
    if (!entry.subWorkflowHistory?.length) continue
    const key = norm(entry.stage)
    const match = result.find(
      (row) =>
        getConnectorSteps(row).length === 0 &&
        key !== '' &&
        (norm(row.stage) === key || norm(row.title) === key),
    )
    if (match) {
      match.subWorkflowHistory = entry.subWorkflowHistory
      continue
    }
    const receivedOn = entry.subWorkflowHistory[0]?.receivedOn
    result.splice(connectorInsertIndex(result, timeOf(receivedOn)), 0, {
      receivedOn,
      stage: entry.stage,
      status: 'Connector',
      subWorkflowHistory: entry.subWorkflowHistory,
      title: entry.stage,
    } as T)
  }
  return result
}
