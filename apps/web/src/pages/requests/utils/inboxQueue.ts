export interface InboxQueueEntry {
  instanceId: string
  workflowId: string
}

export const inboxInstanceId = (row: Record<string, unknown>) =>
  String(row.workflowInstanceId || row.processId || row.id || '')

/** Requests in the order My Inbox shows them: workflow by workflow, "New today" before "Earlier". */
export const inboxQueue = (
  groups: { rows: Record<string, unknown>[]; workflowId: string }[],
  isToday: (row: Record<string, unknown>) => boolean,
): InboxQueueEntry[] =>
  groups.flatMap(({ rows, workflowId }) =>
    [
      ...rows.filter((row) => isToday(row)),
      ...rows.filter((row) => !isToday(row)),
    ].map((row) => ({
      instanceId: inboxInstanceId(row),
      workflowId: String(workflowId),
    })),
  )

/** The requests before and after the open one; none when it is not in the queue. */
export const queueNeighbours = (queue: InboxQueueEntry[], openId: string) => {
  const index = queue.findIndex((entry) => entry.instanceId === openId)
  return index < 0
    ? { next: undefined, prev: undefined }
    : { next: queue[index + 1], prev: queue[index - 1] }
}
