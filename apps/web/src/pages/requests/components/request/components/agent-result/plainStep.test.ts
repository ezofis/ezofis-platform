import { describe, expect, it } from 'vitest'
import { plainStep } from './plainStep'

describe('plainStep', () => {
  it('writes table and field names in words', () => {
    expect(plainStep('Looked up PO-30005 in po_master')).toBe(
      'Looked up PO-30005 in PO Master',
    )
    expect(
      plainStep('Searched earlier tickets in this_workflow for INV-1'),
    ).toBe('Searched earlier tickets in this workflow for INV-1')
    expect(plainStep("Check failed: 'bill_to_address' is required")).toBe(
      "Check failed: 'bill to address' is required",
    )
  })

  it('does not show why a step failed in the agent’s own words', () => {
    expect(
      plainStep(
        "Searched earlier tickets in this_workflow for file (did not work: source 'this_workflow' has no field 'file'; its fields are: ['PO Number', 'M…)",
      ),
    ).toBe(
      'Searched earlier tickets in this workflow for file (could not be done)',
    )
  })

  it('leaves codes from the document alone', () => {
    expect(plainStep('Looked up ITEM_1 in price_list')).toBe(
      'Looked up ITEM_1 in price list',
    )
  })
})
