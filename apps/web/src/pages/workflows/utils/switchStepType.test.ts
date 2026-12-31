import { describe, expect, it } from 'vitest'
import { switchedNodeData } from './switchStepType'

const email = {
  account: 'ap@example.com',
  connectorId: 'c-1',
  initiateBy: ['EMAIL', 'USER'],
  label: 'Email',
  mailInitiate: { connectorId: 'c-1' },
  toolType: 'gmail',
  type: 'trigger',
}

describe('switchedNodeData', () => {
  it('drops every old setting when the type changes', () => {
    expect(
      switchedNodeData(email, {
        label: 'Human task',
        toolType: 'manual_user',
        type: 'action',
      }),
    ).toEqual({
      label: 'Human task',
      toolType: 'manual_user',
      type: 'trigger',
    })
  })

  it('keeps the settings when the same type is picked again', () => {
    const next = { label: 'Email', toolType: 'outlook', type: 'trigger' }
    expect(switchedNodeData(email, next)).toEqual({ ...email, ...next })
  })
})
