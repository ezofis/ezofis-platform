import { describe, expect, it } from 'vitest'
import {
  addApprovalActions,
  blankWorkflowPayload,
  initiateTypeFromPrompt, isAccountsPayablePrompt,
} from './workflowDraft'

const block = (id: string, type: string, label: string) => ({
  id,
  type,
  settings: { label },
})
const link = (fromBlockId: string, toBlockId: string, action = 'Submit') => ({
  action,
  fromBlockId,
  proceedAction: action,
  toBlockId,
})
const actionsFrom = (rules: any[], id: string) =>
  rules
    .filter((r) => r.fromBlockId === id)
    .map((r) => `${r.action}:${r.toBlockId}`)

describe('addApprovalActions', () => {
  it('turns a condition into Reject and Approve on the step before it', () => {
    const { blocks, rules } = addApprovalActions(
      [
        block('s', 'START', 'Submit Leave'),
        block('m', 'INTERNAL_ACTOR', 'Manager Approval'),
        block('c', 'CONDITION', 'Is Leave Approved?'),
        block('h', 'INTERNAL_ACTOR', 'HR Update Balance'),
        block('e', 'END', 'Leave Approved'),
        block('d', 'END', 'Request Denied'),
      ],
      [
        link('s', 'm'),
        link('m', 'c'),
        link('c', 'h'),
        link('c', 'd'),
        link('h', 'e'),
      ],
    )

    expect(blocks.map((b) => b.id)).not.toContain('c')
    expect(actionsFrom(rules, 'm')).toEqual(['Reject:d', 'Approve:h'])
    expect(actionsFrom(rules, 's')).toEqual(['Submit:m'])
    expect(actionsFrom(rules, 'h')).toEqual(['Submit:e'])
  })

  it('adds a Rejected end when an approval step has none to go to', () => {
    const { blocks, rules } = addApprovalActions(
      [
        block('s', 'START', 'Start'),
        block('r', 'INTERNAL_ACTOR', 'Legal Review'),
        block('e', 'END', 'Done'),
      ],
      [link('s', 'r'), link('r', 'e')],
    )

    expect(blocks.some((b) => b.id === 'end_rejected')).toBe(true)
    expect(actionsFrom(rules, 'r')).toEqual([
      'Reject:end_rejected',
      'Approve:e',
    ])
  })
})

describe('blankWorkflowPayload', () => {
  it("carries no other workflow's short name, form or folder", () => {
    const { general } = blankWorkflowPayload('Leave Request', 'Leave.').settings

    expect(general.shortName).toBe('')
    expect(general.initiateUsing).toEqual({
      formId: '',
      repositoryId: '',
      type: 'FORM',
    })
  })
})

describe('isAccountsPayablePrompt', () => {
  it('does not read "approval" as AP', () => {
    expect(isAccountsPayablePrompt('Leave approval')).toBe(false)
    expect(isAccountsPayablePrompt('AP invoice matching')).toBe(true)
  })
})

describe('initiateTypeFromPrompt', () => {
  it('starts from a document when the prompt asks for an upload', () => {
    expect(
      initiateTypeFromPrompt('Staff upload a contract, then legal approves'),
    ).toBe('DOCUMENT')
    expect(initiateTypeFromPrompt('Upload the document and fill a form')).toBe(
      'DOCUMENT_FORM',
    )
  })

  it('keeps the old choice otherwise', () => {
    expect(initiateTypeFromPrompt('Leave request with manager approval')).toBe(
      'FORM',
    )
    expect(initiateTypeFromPrompt('Invoice approval')).toBe('DOCUMENT_FORM')
  })
})
