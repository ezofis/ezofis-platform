import { axiosV6 } from '@/api/axios'

type SharedRequestShare = {
  sourceItemId?: string
  sourceRepositoryId?: string
  workflowInstanceId?: string
}

type SharedRequestTicket = {
  workflowId?: null | string
  workflowInstanceId?: null | string
}

/**
 * A shared-request link only carries the request (workflow instance) id, but
 * opening a request on /requests also needs its workflow id. The shared file's
 * ticket lookup returns both, so find the share's request there.
 *
 * Returns null when the request can't be found; the caller then falls back to
 * the Requests list.
 */
export const resolveSharedRequestDeepLink = async (
  share: SharedRequestShare | null | undefined,
): Promise<null | { processId: string; workflowId: string }> => {
  const processId = String(share?.workflowInstanceId || '').trim()
  const repositoryId = String(share?.sourceRepositoryId || '').trim()
  const itemId = String(share?.sourceItemId || '').trim()
  if (!processId || !repositoryId || !itemId) return null

  try {
    const res = await axiosV6({
      method: 'GET',
      url: `/repositories/${repositoryId}/items/${itemId}/ticket`,
    })
    if (!res?.data?.hasTicket) return null

    const tickets: SharedRequestTicket[] = [
      ...(Array.isArray(res.data.tickets) ? res.data.tickets : []),
      ...(res.data.ticket ? [res.data.ticket] : []),
    ]
    const match = tickets.find(
      (ticket) =>
        ticket?.workflowId &&
        String(ticket.workflowInstanceId || '').toLowerCase() ===
          processId.toLowerCase(),
    )
    return match?.workflowId
      ? { processId, workflowId: String(match.workflowId) }
      : null
  } catch {
    return null
  }
}
