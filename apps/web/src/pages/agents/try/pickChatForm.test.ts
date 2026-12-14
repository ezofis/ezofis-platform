import { describe, expect, it } from 'vitest'
import type { WhereUsedRow } from '@/api/v6/agentUse'
import pickChatForm from './pickChatForm'

const step = (change: Partial<WhereUsedRow>): WhereUsedRow => ({
  copySlug: null,
  formId: 'f2',
  pinnedVersion: null,
  scope: 'shared',
  stepId: 'chat-form',
  stepName: 'Conversational form',
  versionPolicy: 'latest',
  workflowId: 'w1',
  workflowLive: true,
  workflowName: 'Purchases',
  ...change,
})
const forms = [
  { id: 'f1', name: 'Leave' },
  { id: 'f2', name: 'Purchase request' },
]

describe('pickChatForm', () => {
  it('takes the form of the workflow that uses the agent', () => {
    expect(pickChatForm([step({})], forms, '')).toEqual({
      id: 'f2',
      name: 'Purchase request',
      workflowName: 'Purchases',
    })
  })

  it('takes a live workflow before a draft one', () => {
    const draft = step({ formId: 'f1', workflowLive: false })
    expect(pickChatForm([draft, step({})], forms, '')?.id).toBe('f2')
  })

  it('keeps what the person chose last time', () => {
    expect(pickChatForm([step({})], forms, 'f1')?.id).toBe('f1')
  })

  it('takes the only published form, and otherwise asks', () => {
    expect(pickChatForm([], forms.slice(0, 1), '')?.id).toBe('f1')
    expect(pickChatForm([], forms, '')).toBeNull()
    expect(pickChatForm([], forms, 'gone')).toBeNull()
  })
})
