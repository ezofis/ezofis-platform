import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'react'
import { invalidateRequestLists } from './useAllWorkflowsInbox'

/**
 * The request lists stay mounted (hidden) while a request is open, and they
 * only poll for rows still waiting on an agent. A request whose agent finishes
 * while the person is looking at it (for example AP Agent -> Duplicate) would
 * therefore be shown, on Back, with the row from before the agent ran: only
 * the request number, no invoice details. So when an open request is closed
 * the lists are marked stale and reloaded once.
 */
const useRefreshListsOnRequestClose = (selectedItem: unknown) => {
  const queryClient = useQueryClient()
  const isOpen = Boolean(selectedItem)
  const wasOpen = useRef(isOpen)
  useEffect(() => {
    const closed = wasOpen.current && !isOpen
    wasOpen.current = isOpen
    if (closed) invalidateRequestLists(queryClient)
  }, [isOpen, queryClient])
}

export default useRefreshListsOnRequestClose
