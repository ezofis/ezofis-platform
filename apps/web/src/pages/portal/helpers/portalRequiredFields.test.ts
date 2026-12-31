import { describe, expect, it } from 'vitest'
import { getPortalFormProblem } from './portalRequiredFields'

const panels = [
  {
    fields: [
      {
        id: 'reason',
        label: 'Reason',
        type: 'SHORT_TEXT',
        settings: { validation: { fieldRule: 'REQUIRED' } },
      },
    ],
    id: 'p1',
  },
]
const base = {
  blockSettings: {},
  panels,
  userId: 'u1',
  workflow: { workflowJson: { blocks: [] } },
}

describe('getPortalFormProblem', () => {
  it('names a required field left blank', () => {
    expect(getPortalFormProblem({ ...base, formModel: {} })).toEqual({
      field: 'Reason',
    })
  })

  it('passes once the field is filled', () => {
    expect(
      getPortalFormProblem({ ...base, formModel: { reason: 'Test' } }),
    ).toBeNull()
  })
})
