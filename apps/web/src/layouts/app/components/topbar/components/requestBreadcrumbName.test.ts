import { describe, expect, it } from 'vitest'
import { getRequestBreadcrumbName } from './requestBreadcrumbName'

const base = {
  isNewRequest: false,
  isRequestOpen: false,
  listWorkflowName: null,
  rawWorkflowData: null,
  selectedWorkflow: null,
}

describe('getRequestBreadcrumbName', () => {
  it('shows the open request workflow', () => {
    expect(
      getRequestBreadcrumbName({
        ...base,
        isRequestOpen: true,
        listWorkflowName: 'Invoice Process',
        selectedWorkflow: { name: 'Accounts Payable' },
      }),
    ).toBe('Accounts Payable')
  })

  it('shows the workflow of the list on screen', () => {
    expect(
      getRequestBreadcrumbName({
        ...base,
        listWorkflowName: 'Invoice Process',
      }),
    ).toBe('Invoice Process')
  })

  it('on New Submission prefers the workflow loaded for the upload over a stale selectedWorkflow', () => {
    expect(
      getRequestBreadcrumbName({
        ...base,
        isNewRequest: true,
        rawWorkflowData: { name: 'Invoice Process' },
        selectedWorkflow: { name: 'Accounts Payable' },
      }),
    ).toBe('Invoice Process')
  })

  it('on New Submission falls back to selectedWorkflow, and to empty', () => {
    expect(
      getRequestBreadcrumbName({
        ...base,
        isNewRequest: true,
        selectedWorkflow: { name: 'Accounts Payable' },
      }),
    ).toBe('Accounts Payable')
    expect(getRequestBreadcrumbName(base)).toBe('')
  })
})
