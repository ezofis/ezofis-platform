import { describe, expect, it } from 'vitest'
import { isForwardAction, isMismatchDecision } from './mismatch'

describe('mismatch helpers', () => {
  it('recognises a mismatch only', () => {
    expect(isMismatchDecision('NOT MATCHED')).toBe(true)
    expect(isMismatchDecision('Not_Matched')).toBe(true)
    expect(isMismatchDecision('MATCHED')).toBe(false)
    expect(isMismatchDecision('PARTIALLY MATCHED')).toBe(false)
  })

  it('warns on actions that move the invoice on, not on stopping ones', () => {
    expect(isForwardAction('Verify')).toBe(true)
    expect(isForwardAction('Approve')).toBe(true)
    expect(isForwardAction('Reject')).toBe(false)
    expect(isForwardAction('Save')).toBe(false)
  })
})
