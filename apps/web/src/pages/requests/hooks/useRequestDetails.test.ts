import { describe, expect, it } from 'vitest'
import {
  GENERIC_AGENT_MAX_POLLS,
  genericAgentStepStillPolling,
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
