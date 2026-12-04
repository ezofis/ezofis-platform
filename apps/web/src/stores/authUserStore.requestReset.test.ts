// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import requestStore from '@/pages/requests/stores/useRequestStore'
import authUserStore from './authUserStore'

const savedState = () =>
  JSON.parse(sessionStorage.getItem('v6_request_store') || '{}').state

describe('sign-out and the open request', () => {
  beforeEach(() => {
    sessionStorage.clear()
    requestStore
      .getState()
      .openRequest(
        { processId: 'p-1', requestNo: 'INV-1' },
        { id: 'wf-1', name: 'Accounts Payable' },
        'Inbox',
      )
    requestStore
      .getState()
      .setPendingDeepLink({ processId: 'p-1', workflowId: 'wf-1' })
  })

  it('forgets the open request, in memory and in the tab storage', () => {
    expect(savedState().selectedItem).toBeTruthy()

    authUserStore.getState().resetAuthState()

    expect(requestStore.getState().selectedItem).toBeNull()
    expect(requestStore.getState().pendingDeepLink).toBeNull()
    expect(savedState()).toMatchObject({
      isRequestOpen: false,
      selectedItem: null,
      selectedWorkflow: null,
    })
  })

  // Log out clears sessionStorage before the page reloads, and any later store
  // write saves the whole state again.
  it('stays forgotten when the store is written to again', () => {
    sessionStorage.clear()
    authUserStore.getState().resetAuthState()

    requestStore.getState().setListWorkflowName(null)

    expect(savedState().selectedItem).toBeNull()
    expect(savedState().isRequestOpen).toBe(false)
  })
})
