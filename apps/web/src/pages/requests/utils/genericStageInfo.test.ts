import { describe, expect, it } from 'vitest'
import { getGenericStageInfo } from './workflow.utils'

// Circular Management shape: a condition's "NOT SATISFIED" route is red in
// the designer and leads to Review Members.
const workflow = {
  blocks: [
    { id: 'cond', type: 'CONDITION', settings: { label: 'Condition' } },
    {
      id: 'review',
      type: 'INTERNAL_ACTOR',
      settings: { label: 'Review Members' },
    },
    {
      id: 'board',
      type: 'INTERNAL_ACTOR',
      settings: { label: 'Board Review' },
    },
    { id: 'end', type: 'END', settings: { label: 'Approved & Completed' } },
  ],
  rules: [
    {
      action: 'NOT SATISFIED',
      buttonColor: 'red',
      fromBlockId: 'cond',
      toBlockId: 'review',
    },
    {
      action: 'Submit',
      buttonColor: 'green',
      fromBlockId: 'review',
      toBlockId: 'board',
    },
    {
      action: 'Submit',
      buttonColor: 'red',
      fromBlockId: 'board',
      toBlockId: 'end',
    },
  ],
}

describe('getGenericStageInfo color', () => {
  it('never returns red: a stage reached by a red route shows primary', () => {
    const info = getGenericStageInfo(workflow, {
      activityId: 'review',
      stage: 'Review Members',
    })
    expect(info.color).toBe('primary')
  })

  it('keeps other route colors', () => {
    const info = getGenericStageInfo(workflow, {
      activityId: 'board',
      stage: 'Board Review',
    })
    expect(info.color).toBe('green')
  })

  it('is green on the END block whatever the route color', () => {
    const info = getGenericStageInfo(workflow, {
      activityId: 'end',
      stage: 'Approved & Completed',
    })
    expect(info.color).toBe('green')
  })
})
