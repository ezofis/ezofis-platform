import { describe, expect, it } from 'vitest'
import { groupByWorkflow, stepOptions } from './useItModel'

describe('stepOptions', () => {
  it('lists every step but the end, by the name the editor shows', () => {
    const workflow = {
      workflowJson: JSON.stringify({
        blocks: [
          { id: 'start', type: 'START', settings: { label: 'Start' } },
          { id: 'act_intake', name: 'Intake', type: 'INTERNAL' },
          { id: 'act_x', type: 'INTERNAL' },
          { id: 'end', type: 'END', settings: { label: 'End' } },
          { type: 'INTERNAL', settings: { label: 'no id' } },
        ],
        rules: [],
      }),
    }
    expect(stepOptions(workflow)).toEqual([
      { id: 'start', name: 'Start' },
      { id: 'act_intake', name: 'Intake' },
      { id: 'act_x', name: 'act_x' },
    ])
  })

  it('is empty without a definition', () => {
    expect(stepOptions(null)).toEqual([])
    expect(stepOptions({ workflowJson: 'not json' })).toEqual([])
  })
})

describe('groupByWorkflow', () => {
  it('keeps server order and puts the steps of one workflow together', () => {
    const groups = groupByWorkflow([
      { stepId: 'a', workflowId: 'w1' },
      { stepId: 'b', workflowId: 'w2' },
      { stepId: 'c', workflowId: 'w1' },
    ])
    expect(groups.map((g) => g.workflowId)).toEqual(['w1', 'w2'])
    expect(groups[0].rows.map((r) => r.stepId)).toEqual(['a', 'c'])
  })
})
