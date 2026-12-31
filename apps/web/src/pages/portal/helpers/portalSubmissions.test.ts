import { describe, expect, it, vi } from 'vitest'
import {
  classifyStatus,
  isOwnSubmission,
  listPortalSubmissions,
} from './portalSubmissions'

vi.mock('@/api/axios', () => ({
  axiosV6: vi.fn(async ({ url }: { url: string }) => ({
    data: {
      items: url.endsWith('inbox')
        ? [{ instanceId: 'theirs', requesterUserId: 'aaaa' }]
        : url.endsWith('sent')
          ? [{ instanceId: 'mine', requesterUserId: 'bbbb' }]
          : [],
    },
    status: 200,
  })),
}))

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

describe('isOwnSubmission', () => {
  const byOther = { requesterUserId: 'AAAA' }

  it('leaves out requests the user only handled', () => {
    expect(isOwnSubmission(byOther, 'sent', 'bbbb')).toBe(false)
    expect(isOwnSubmission(byOther, 'completed', 'bbbb')).toBe(false)
  })

  it('keeps own requests and those waiting for the user', () => {
    expect(isOwnSubmission(byOther, 'completed', 'aaaa')).toBe(true)
    expect(isOwnSubmission(byOther, 'inbox', 'bbbb')).toBe(true)
  })

  it('keeps everything when the requester is not known', () => {
    expect(isOwnSubmission({}, 'sent', 'bbbb')).toBe(true)
  })
})

describe('listPortalSubmissions', () => {
  it('marks a request waiting for the user but raised by someone else', async () => {
    const { submissions } = await listPortalSubmissions({
      userId: 'bbbb',
      workflows: [{ id: 'w1', name: 'Purchase' }],
    } as Parameters<typeof listPortalSubmissions>[0])

    expect(
      Object.fromEntries(submissions.map((row) => [row.id, row.isOwn])),
    ).toEqual({ mine: true, theirs: false })
  })
})
