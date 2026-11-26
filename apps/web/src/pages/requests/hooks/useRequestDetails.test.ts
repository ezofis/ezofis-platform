import { describe, expect, it } from 'vitest'
import {
  GENERIC_AGENT_MAX_POLLS,
  genericAgentStepStillPolling,
  pickFinishedStepAfterMoveOn,
} from './useRequestDetails'

describe('genericAgentStepStillPolling', () => {
  it('polls a generic Agent step until the cap, then stops', () => {
    expect(genericAgentStepStillPolling('AGENT', 0)).toBe(true)
    expect(
      genericAgentStepStillPolling('agent', GENERIC_AGENT_MAX_POLLS - 1),
    ).toBe(true)
    expect(genericAgentStepStillPolling('AGENT', GENERIC_AGENT_MAX_POLLS)).toBe(
      false,
    )
  })

  it('leaves every other stage type to the legacy rules', () => {
    for (const stage of [
      'QUALIFY_AGENT',
      'AP_AGENT',
      'INTERNAL_ACTOR',
      '',
      null,
      undefined,
    ])
      expect(genericAgentStepStillPolling(stage, 1000)).toBeUndefined()
  })
})

describe('pickFinishedStepAfterMoveOn', () => {
  const endRow = {
    completedAtUtc: '2026-11-26T11:36:45Z',
    stageType: 'END',
    transactionId: 'tx-end',
  }

  it('returns the End row when the opened step moved on and only the finished request is left', () => {
    expect(pickFinishedStepAfterMoveOn([endRow], 'tx-agent')).toBe(endRow)
  })

  it('returns null while the opened step is still there or the request is live', () => {
    expect(
      pickFinishedStepAfterMoveOn(
        [endRow, { stageType: 'AP_AGENT', transactionId: 'tx-agent' }],
        'tx-agent',
      ),
    ).toBeNull()
    expect(
      pickFinishedStepAfterMoveOn(
        [endRow, { stageType: 'INTERNAL_ACTOR', transactionId: 'tx-2' }],
        'tx-agent',
      ),
    ).toBeNull()
  })

  it('returns null for a completed row that is not an End step, and with nothing opened', () => {
    expect(
      pickFinishedStepAfterMoveOn(
        [{ completedAtUtc: '2026-11-26T11:36:45Z', stageType: 'AP_AGENT' }],
        'tx-agent',
      ),
    ).toBeNull()
    expect(pickFinishedStepAfterMoveOn([endRow], '')).toBeNull()
    expect(pickFinishedStepAfterMoveOn([], 'tx-agent')).toBeNull()
  })
})
