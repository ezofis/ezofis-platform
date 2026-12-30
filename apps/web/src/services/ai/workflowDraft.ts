// What the AI builder hands to the canvas: settings of its own (never another
// workflow's) and approval steps a person can actually approve or reject.

const APPROVAL_LABEL = /approv|review|sign[\s-]?off|verif|authori[sz]/i
const REFUSAL_LABEL = /reject|den(y|ied)|declin|cancel|return|not\s/i

export const isAccountsPayablePrompt = (prompt: string) =>
  /\b(accounts payable|ap|invoices?)\b/i.test(prompt || '')

/** The start a new workflow takes from its prompt: a file upload when it asks for one, else a form. */
export const initiateTypeFromPrompt = (prompt: string) => {
  const text = prompt || ''
  const asksUpload =
    /\bupload(s|ed|ing)?\b[^.]{0,40}\b(document|file|contract|attachment|pdf|scan)s?\b/i.test(
      text,
    ) || /\b(document|file|contract|pdf)s? upload/i.test(text)
  if (!asksUpload)
    return isAccountsPayablePrompt(text) ? 'DOCUMENT_FORM' : 'FORM'
  return isAccountsPayablePrompt(text) || /\bform\b/i.test(text)
    ? 'DOCUMENT_FORM'
    : 'DOCUMENT'
}

export function blankWorkflowPayload(
  name: string,
  description: string,
  initiateType: 'DOCUMENT' | 'DOCUMENT_FORM' | 'FORM' = 'FORM',
): any {
  return {
    settings: {
      general: {
        description,
        initiateUsing: { formId: '', repositoryId: '', type: initiateType },
        name,
        // Left empty so it follows the workflow name.
        shortName: '',
      },
      publish: { publishOption: 'DRAFT' },
    },
  }
}

const rule = (fromBlockId: string, toBlockId: string, action: string) => ({
  action,
  confirm: false,
  fromBlockId,
  id: `r_${fromBlockId}_${toBlockId}_${action.toLowerCase()}`,
  left: 0,
  passwordAccess: false,
  proceedAction: action,
  remarks: false,
  signature: false,
  toBlockId,
  top: 0,
})

const labelOf = (block: any) => String(block?.settings?.label || '')
const typeOf = (block: any) => String(block?.type || '').toUpperCase()

/**
 * A generated condition has nothing to test, so it would wait on a person with
 * only a "SATISFIED" button. Its two routes become the Approve and Reject of
 * the step before it, and every approval step gets both.
 */
export function addApprovalActions(
  rawBlocks: any[],
  rawRules: any[],
): { blocks: any[]; rules: any[] } {
  let blocks = [...rawBlocks]
  let rules = [...rawRules]
  const byId = (id: string) => blocks.find((b) => String(b.id) === String(id))
  // Where each step goes when refused, as a removed condition said.
  const refusedTo = new Map<string, string>()

  for (const condition of blocks.filter((b) => typeOf(b) === 'CONDITION')) {
    const id = String(condition.id)
    const out = rules.filter((r) => r.fromBlockId === id)
    const refused =
      out.find((r) => REFUSAL_LABEL.test(labelOf(byId(r.toBlockId)))) ?? out[1]
    const passed = out.find((r) => r !== refused)
    const incoming = rules.filter((r) => r.toBlockId === id)

    rules = rules.filter((r) => r.fromBlockId !== id && r.toBlockId !== id)
    blocks = blocks.filter((b) => b !== condition)
    if (!passed) continue

    for (const before of incoming) {
      rules.push(rule(before.fromBlockId, passed.toBlockId, 'Submit'))
      if (refused) refusedTo.set(before.fromBlockId, refused.toBlockId)
    }
  }

  const isApproval = (block: any) =>
    typeOf(block) === 'INTERNAL_ACTOR' &&
    (APPROVAL_LABEL.test(labelOf(block)) || refusedTo.has(String(block.id)))

  let rejectedId = blocks.find(
    (b) => typeOf(b) === 'END' && REFUSAL_LABEL.test(labelOf(b)),
  )?.id

  for (const step of blocks.filter(isApproval)) {
    const id = String(step.id)
    const forward = rules.find(
      (r) => r.fromBlockId === id && !REFUSAL_LABEL.test(String(r.action)),
    )
    if (!forward) continue

    let target = refusedTo.get(id) ?? rejectedId
    if (!target) {
      rejectedId = 'end_rejected'
      target = rejectedId
      blocks.push({
        color: '#EF4444',
        height: 90,
        icon: 'mdi-close-circle',
        id: rejectedId,
        left: Number(step.left) || 280,
        top: (Number(step.top) || 70) + 180,
        type: 'END',
        width: 175,
        settings: { label: 'Rejected' },
      })
    }

    // Reject first: the request page puts the last action on the right.
    rules = [
      ...rules.filter((r) => r.fromBlockId !== id),
      rule(id, String(target), 'Reject'),
      rule(id, forward.toBlockId, 'Approve'),
    ]
  }

  return { blocks, rules }
}
