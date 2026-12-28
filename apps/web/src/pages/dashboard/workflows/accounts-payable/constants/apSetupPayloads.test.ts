import { describe, expect, it } from 'vitest'
import apSetupPayloads from './apSetupPayloads.json'

const { blocks, rules } = apSetupPayloads.workflowPayload

const apBlockId = blocks.find((b) => b.type === 'AP_AGENT')!.id
const rejectedEndId = blocks.find(
  (b) => b.type === 'END' && b.settings.label === 'Rejected',
)!.id

/** The block an AP Agent result sends the invoice to. */
const targetOf = (result: string) =>
  rules.find((r) => r.fromBlockId === apBlockId && r.proceedAction === result)!
    .toBlockId

describe('the AP setup workflow rules', () => {
  it.each([
    'MATCHED',
    'NOT MATCHED',
    'PARTIALLY MATCHED',
    'DUPLICATE',
    'NON-INVOICE',
  ])('shows Reject, then Verify, to the Verifier of a %s invoice', (result) => {
    const actions = rules.filter((r) => r.fromBlockId === targetOf(result))

    expect(actions.map((r) => r.proceedAction)).toEqual([
      'Reject',
      'Verify',
    ])
    expect(actions.find((r) => r.proceedAction === 'Reject')!.toBlockId).toBe(
      rejectedEndId,
    )
  })

  it('shows Reject, then Approve, to the Approver', () => {
    const approverId = blocks.find((b) => b.settings.label === 'Approver')!.id
    const actions = rules.filter((r) => r.fromBlockId === approverId)

    expect(actions.map((r) => r.proceedAction)).toEqual([
      'Reject',
      'Approve',
    ])
    expect(actions.find((r) => r.proceedAction === 'Reject')!.toBlockId).toBe(
      rejectedEndId,
    )
  })

  it('gives every rule its own id', () => {
    expect(new Set(rules.map((r) => r.id)).size).toBe(rules.length)
  })
})
