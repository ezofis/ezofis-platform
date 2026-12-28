import { describe, expect, it } from 'vitest'
import {
  countInboxSplit,
  filterInboxItemsByTab,
  isActionableListTab,
  isAwaitingApAgentResult,
  isExceptionInboxItem,
  isRejectedInboxItem,
} from './inboxList.utils'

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

describe('Not Matched invoices and the Exceptions tab', () => {
  const invoice = (decision: string) => ({ _agentResponse: { decision } })

  it.each(['NOT MATCHED', 'Not Matched', 'NOT_MATCHED', 'NO MATCH'])(
    'counts a %s invoice as an exception',
    (decision) => {
      expect(isExceptionInboxItem(invoice(decision))).toBe(true)
    },
  )

  it('reads the Matched Status field of the form', () => {
    const item = {
      ...invoice(''),
      formData: { fields: { '2MH_BMDFEVKsU0uAQjoI1': 'Not Matched' } },
    }
    expect(isExceptionInboxItem(item)).toBe(true)
  })

  it('leaves matched and partially matched invoices out', () => {
    expect(isExceptionInboxItem(invoice('MATCHED'))).toBe(false)
    expect(isExceptionInboxItem(invoice('PARTIALLY MATCHED'))).toBe(false)
  })

  it('does not mark a Not Matched invoice as rejected', () => {
    expect(isRejectedInboxItem(invoice('NOT MATCHED'))).toBe(false)
  })

  it('counts and lists it under Exceptions, and keeps it under Invoices', () => {
    const items = [invoice('MATCHED'), invoice('NOT MATCHED')]

    expect(countInboxSplit(items)).toEqual({
      exceptionsCount: 1,
      inboxTabCount: 2,
    })
    expect(filterInboxItemsByTab(items, 'Exceptions')).toEqual([items[1]])
    expect(filterInboxItemsByTab(items, 'Inbox')).toEqual(items)
  })
})

describe('the list tabs a request can be acted on from', () => {
  it.each(['Inbox', 'Invoices', 'Exceptions', ' exceptions '])(
    'offers the stage buttons from %s',
    (tab) => {
      expect(isActionableListTab(tab)).toBe(true)
    },
  )

  it.each(['Sent', 'Processed', 'Completed', '', undefined])(
    'offers none from %s',
    (tab) => {
      expect(isActionableListTab(tab)).toBe(false)
    },
  )

  it('knows a tab by its translated name', () => {
    expect(isActionableListTab('Translated', ['Translated'])).toBe(true)
  })
})
