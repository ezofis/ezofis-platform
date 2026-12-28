import { describe, expect, it } from 'vitest'
import payloads from './documentApprovalPayloads.json'

const { blocks, rules } = payloads.workflowPayload

describe('Document Approval setup', () => {
  const verifier = blocks.find((b) => b.settings.label === 'Document Verifier')
  const actions = rules.filter((r) => r.fromBlockId === verifier?.id)

  it('offers Reject before Approve', () => {
    expect(actions.map((r) => r.proceedAction)).toEqual(['Reject', 'Approve'])
  })

  it('asks before approving', () => {
    expect(actions.find((r) => r.proceedAction === 'Approve')?.confirm).toBe(
      true,
    )
  })

  it('ends a rejection on its own Rejected step', () => {
    const reject = actions.find((r) => r.proceedAction === 'Reject')
    const end = blocks.find((b) => b.id === reject?.toBlockId)
    expect(end?.type).toBe('END')
    expect(end?.settings.label).toBe('Rejected')
  })
})
