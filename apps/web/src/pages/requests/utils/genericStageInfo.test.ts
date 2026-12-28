import { describe, expect, it } from 'vitest'
import { getGenericStageInfo, getStageNameFromWorkflow } from './workflow.utils'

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

describe('getGenericStageInfo on a Sent row', () => {
  it('reads the current step, not the step the row was written on', () => {
    // Written at the Condition, the request now sits on Review Members.
    const info = getGenericStageInfo(workflow, {
      activityId: 'cond',
      currentActivityId: 'review',
      stage: 'Review Members',
    })
    expect(info.currentLabel).toBe('Review Members')
    expect(info.previousLabel).toBe('Condition')
    expect(info.color).toBe('primary')
  })
})

describe('getStageNameFromWorkflow', () => {
  it('uses the designer label when the block is the row stage', () => {
    expect(getStageNameFromWorkflow('review', workflow, 'INTERNAL_ACTOR')).toBe(
      'Review Members',
    )
  })

  it('returns nothing when the block is another kind than the row stage', () => {
    // A Sent row waiting on a Workflow Connector still carries the
    // Condition's activity id; the list must keep "Workflow Connector".
    expect(
      getStageNameFromWorkflow('cond', workflow, 'WORKFLOW_CONNECTOR'),
    ).toBeNull()
  })

  it('still resolves when the row has no stage type', () => {
    expect(getStageNameFromWorkflow('cond', workflow)).toBe('Condition')
  })
})

describe('getGenericStageInfo rejected', () => {
  const ended = {
    blocks: [
      { id: 'no', type: 'END', settings: { label: 'Rejected' } },
      { id: 'yes', type: 'END', settings: { label: 'Completed' } },
    ],
    rules: [],
  }

  it('is red on a Rejected end step', () => {
    const info = getGenericStageInfo(ended, {
      activityId: 'no',
      stage: 'Rejected',
    })
    expect(info).toMatchObject({ color: 'red', isRejected: true })
  })

  it('stays green on a Completed end step', () => {
    const info = getGenericStageInfo(ended, {
      activityId: 'yes',
      stage: 'Completed',
    })
    expect(info).toMatchObject({ color: 'green', isRejected: false })
  })

  it('does not mark a waiting stage that only mentions rejection', () => {
    const info = getGenericStageInfo(
      {
        blocks: [{ id: 'r', type: 'INTERNAL_ACTOR' }],
        rules: [{ action: 'Submit', fromBlockId: 'r', toBlockId: 'x' }],
      },
      { activityId: 'r', stage: 'Rejection Review' },
    )
    expect(info.isRejected).toBe(false)
  })
})
