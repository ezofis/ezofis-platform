import { describe, expect, it } from 'vitest'
import { isAwaitingApAgentResult } from './inboxList.utils'

const NOW = Date.parse('2026-11-26T10:40:00Z')

const row = (extra: Record<string, unknown> = {}) => ({
  _agentData: [],
  _agentResponse: null,
  stageType: 'AP_AGENT',
  transactionCreatedAt: '2026-11-26T10:38:35.77123Z',
  ...extra,
})

describe('isAwaitingApAgentResult', () => {
  it('is true for a freshly raised AP Agent request with no agent result', () => {
    expect(isAwaitingApAgentResult(row(), NOW)).toBe(true)
  })

  it('is false once the agent result is on the row', () => {
    const done = row({
      _agentData: [{ decision: 'Duplicate' }],
      _agentResponse: { decision: 'Duplicate' },
    })
    expect(isAwaitingApAgentResult(done, NOW)).toBe(false)
  })

  it('is false for other stages and for completed requests', () => {
    expect(
      isAwaitingApAgentResult(row({ stageType: 'INTERNAL_ACTOR' }), NOW),
    ).toBe(false)
    expect(
      isAwaitingApAgentResult(
        row({ completedAtUtc: '2026-11-26T10:39:00Z' }),
        NOW,
      ),
    ).toBe(false)
  })

  it('gives up after 10 minutes so a silent agent does not spin forever', () => {
    const old = row({ transactionCreatedAt: '2026-11-26T10:20:00Z' })
    expect(isAwaitingApAgentResult(old, NOW)).toBe(false)
  })

  it('reads a time without a zone as UTC and ignores a missing time', () => {
    expect(
      isAwaitingApAgentResult(
        row({ transactionCreatedAt: '2026-11-26T10:38:35' }),
        NOW,
      ),
    ).toBe(true)
    expect(
      isAwaitingApAgentResult(row({ transactionCreatedAt: undefined }), NOW),
    ).toBe(false)
  })
})
