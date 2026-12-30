import { describe, expect, it } from 'vitest'
import { classifyStatus } from './portalSubmissions'

describe('classifyStatus', () => {
  it('does not call a waiting request approved', () => {
    const atApprover = { stage: 'Approver', status: 'Matched' }
    expect(classifyStatus(atApprover, {}, 'sent')).toBe('Pending')
    expect(classifyStatus(atApprover, {}, 'inbox')).toBe('Action Required')
  })

  it('keeps finished and rejected requests as they are', () => {
    expect(classifyStatus({ stage: 'Paid' }, {}, 'completed')).toBe('Approved')
    expect(classifyStatus({ status: 'Rejected' }, {}, 'completed')).toBe(
      'Rejected',
    )
  })
})
