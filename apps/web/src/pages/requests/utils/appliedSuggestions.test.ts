// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import {
  loadAppliedSuggestions,
  loadAppliedValues,
  saveAppliedSuggestions,
  saveAppliedValues,
} from './appliedSuggestions'

const ticketA = {
  id: 6,
  requestNo: 'REQ-2',
  transactionId: '11111111-1111-4111-8111-111111111111',
  workflowInstanceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
}
// Another workspace or workflow: the same row id and request number.
const ticketB = {
  id: 6,
  requestNo: 'REQ-2',
  transactionId: '22222222-2222-4222-8222-222222222222',
  workflowInstanceId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
}

describe('applied suggestions', () => {
  beforeEach(() => localStorage.clear())

  it('never shows a value applied on another ticket with the same number', () => {
    saveAppliedValues(ticketA, undefined, { Supplier: 'Example Supplier A' })
    saveAppliedSuggestions(ticketA, undefined, { Supplier: true })

    expect(loadAppliedValues(ticketB)).toEqual({})
    expect(loadAppliedSuggestions(ticketB)).toEqual({})
  })

  it('ignores values an earlier version stored under a request number', () => {
    const old = JSON.stringify({ Supplier: 'Example Supplier A' })
    localStorage.setItem('ezofis_applied_values_REQ-2', old)
    localStorage.setItem('ezofis_applied_values_6', old)

    expect(loadAppliedValues(ticketB, 'REQ-2')).toEqual({})
  })

  it('keeps the values of a ticket when it moves to its next step', () => {
    saveAppliedValues(ticketA, undefined, { Supplier: 'Example Supplier A' })
    saveAppliedSuggestions(ticketA, undefined, { Supplier: true })
    const nextStep = {
      ...ticketA,
      transactionId: '33333333-3333-4333-8333-333333333333',
    }

    expect(loadAppliedValues(nextStep)).toEqual({
      Supplier: 'Example Supplier A',
    })
    expect(loadAppliedSuggestions(nextStep)).toEqual({ Supplier: true })
  })

  it('remembers nothing for a ticket without a unique id', () => {
    saveAppliedValues({ id: 6, requestNo: 'REQ-2' }, 'REQ-2', { Supplier: 'A' })

    expect(localStorage.length).toBe(0)
  })
})
