import { suggestWorkflow } from '../screens/WorkflowSheets'
import { fieldOptions, mergeRequests, missingWfRequired, parseWorkflowForm, prefillByLabel, startPayload } from './workflows'

const formJson = (fields: object[], extra: object = {}) => JSON.stringify({ panels: [{ id: 'p1', fields }], ...extra })

describe('parseWorkflowForm', () => {
  it('reads supported fields and skips headings and hidden fields', () => {
    const form = parseWorkflowForm(
      formJson([
        { id: 'h', type: 'HEADING', label: 'Details' },
        { id: 'a', type: 'SHORT_TEXT', label: 'Invoice Number', settings: { validation: { fieldRule: 'REQUIRED' } } },
        { id: 'b', type: 'CURRENCY_AMOUNT', label: 'Amount' },
        { id: 'c', type: 'DATE', label: 'Invoice Date', isRequired: true },
        { id: 'd', type: 'SINGLE_SELECT', label: 'Currency', settings: { specific: { optionsType: 'CUSTOM', customOptions: 'USD, EUR' } } },
        { id: 'e', type: 'YES_NO_TOGGLE', label: 'Urgent' },
        { id: 'f', type: 'SHORT_TEXT', label: 'Secret', settings: { general: { hidden: true } } },
        { id: 'g', type: 'CALCULATED', label: 'Total' },
      ]),
    )
    expect(form.blockers).toEqual([])
    expect(form.fields.map((f) => [f.id, f.kind, f.required])).toEqual([
      ['a', 'text', true],
      ['b', 'number', false],
      ['c', 'date', true],
      ['d', 'select', false],
      ['e', 'yesno', false],
    ])
    expect(form.fields.find((f) => f.id === 'd')!.options).toEqual(['USD', 'EUR'])
    expect(form.fields.find((f) => f.id === 'e')!.options).toEqual(['Yes', 'No'])
  })

  it('unwraps formJson / _json wrappers', () => {
    const form = parseWorkflowForm({ formJson: JSON.stringify({ _json: formJson([{ id: 'a', type: 'SHORT_TEXT', label: 'A' }]) }) })
    expect(form.fields.map((f) => f.id)).toEqual(['a'])
  })

  it('sends forms with rules to EZOFIS', () => {
    const form = parseWorkflowForm(formJson([{ id: 'a', type: 'SHORT_TEXT', label: 'A' }], { settings: { rules: [{ id: 'r1' }] } }))
    expect(form.hasRules).toBe(true)
    expect(form.blockers[0]).toMatch(/rules/)
  })

  it('sends forms with a required field it cannot fill to EZOFIS, and skips optional ones', () => {
    const required = parseWorkflowForm(formJson([{ id: 't', type: 'TABLE', label: 'Line items', isRequired: true }]))
    expect(required.blockers).toEqual(['"Line items" can only be filled in EZOFIS.'])
    const optional = parseWorkflowForm(formJson([{ id: 't', type: 'FILE_UPLOAD', label: 'Extra files' }]))
    expect(optional.blockers).toEqual([])
    expect(optional.fields).toEqual([])
    const master = parseWorkflowForm(
      formJson([{ id: 'm', type: 'SINGLE_SELECT', label: 'Vendor', isRequired: true, settings: { specific: { optionsType: 'MASTER' } } }]),
    )
    expect(master.blockers).toHaveLength(1)
  })

  it('reports an unknown layout', () => {
    expect(parseWorkflowForm({ something: 1 }).blockers).toHaveLength(1)
  })
})

describe('fieldOptions', () => {
  it('splits custom options by new line or comma and reads dynamic options', () => {
    expect(fieldOptions({ settings: { specific: { customOptions: 'A\nB', separateOptionsUsing: 'NEWLINE' } } })).toEqual(['A', 'B'])
    expect(fieldOptions({ settings: { specific: { optionsType: 'DYNAMIC', options: ['X', { name: 'Y' }] } } })).toEqual(['X', 'Y'])
    expect(fieldOptions({ settings: { specific: { optionsType: 'REPOSITORY' } } })).toBeNull()
  })
})

describe('filling and starting', () => {
  const form = parseWorkflowForm(
    formJson([
      { id: 'inv', type: 'SHORT_TEXT', label: 'Invoice number', isRequired: true },
      { id: 'amt', type: 'NUMBER', label: 'Amount' },
      { id: 'cur', type: 'SINGLE_SELECT', label: 'Currency', settings: { specific: { customOptions: 'USD,EUR' } } },
      { id: 'rd', type: 'DATE', label: 'Received date' },
    ]),
  )

  it('pre-fills by label, ignoring case and punctuation; skips select values that are not options', () => {
    expect(
      prefillByLabel(form.fields, { 'Invoice Number': '5105663929', Currency: 'INR', 'Received Date': '2026-12-02T09:14:00', Amount: '' }),
    ).toEqual({ inv: '5105663929', rd: '2026-12-02' })
  })

  it('lists empty required fields', () => {
    expect(missingWfRequired(form.fields, { inv: ' ' }).map((f) => f.id)).toEqual(['inv'])
  })

  it('builds the start/json body: values by field id, numbers as numbers, documents as staged items', () => {
    expect(
      startPayload(form.fields, { inv: '5105663929', amt: '408.60', cur: '' }, [
        { repositoryId: 'r1', itemId: 'email', fileName: 'mail.eml' },
        { repositoryId: 'r1', itemId: 'pdf', fileName: 'inv.pdf' },
      ]),
    ).toEqual({
      formData: { inv: '5105663929', amt: 408.6 },
      stagedFiles: [
        { repositoryId: 'r1', itemId: 'email', fileName: 'mail.eml' },
        { repositoryId: 'r1', itemId: 'pdf', fileName: 'inv.pdf' },
      ],
      context: undefined,
    })
  })
})

describe('requests and workflow choice', () => {
  it('merges inbox and sent rows: one per request, inbox first, newest first', () => {
    const list = mergeRequests(
      [{ workflowInstanceId: 'i1', referenceNumber: 'EXP-1', stage: 'Approver', createdAtUtc: '2026-12-01' }],
      [
        { workflowInstanceId: 'i1', referenceNumber: 'EXP-1', stage: 'Old', createdAtUtc: '2026-12-01' },
        { workflowInstanceId: 'i2', referenceNumber: 'EXP-2', createdAtUtc: '2026-12-03' },
        { referenceNumber: 'no id' },
      ],
      'wf',
    )
    expect(list.map((r) => [r.requestNo, r.mailbox, r.stage])).toEqual([
      ['EXP-2', 'sent', ''],
      ['EXP-1', 'inbox', 'Approver'],
    ])
  })

  it('suggests the workflow named after the document type', () => {
    const wfs = [
      { id: 'a', name: 'Contract Approval' },
      { id: 'b', name: 'Invoice Approval (P2P)' },
    ]
    expect(suggestWorkflow(wfs, { 'Document Type': 'Invoice' })).toBe('b')
    expect(suggestWorkflow(wfs, { Supplier: 'X' })).toBe('')
  })
})
