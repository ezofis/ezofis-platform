import { describe, expect, it } from 'vitest'
import apSetupPayloads from '../constants/apSetupPayloads.json'
import { applyQuickBooksPoMaster, isQuickBooksErp } from './quickBooksPoMaster'

// The AP agent block as the setup template has it: pointing at the internal PO master form.
const templateBlock = () => ({
  type: 'AP_AGENT',
  settings: {
    apAgent: {
      connectorId: '',
      formId: '123',
      resource: 'FORM',
      someOtherSetting: 'kept',
    },
    connectorId: '',
    formId: '123',
    poMasterSourceType: 'internal',
    resource: 'FORM',
    toolType: 'ap_agent',
  },
})

describe('QuickBooks PO master', () => {
  it('recognises QuickBooks only', () => {
    expect(isQuickBooksErp('QuickBooks')).toBe(true)
    expect(isQuickBooksErp('FILE_BASED_IMPORT')).toBe(false)
    expect(isQuickBooksErp('PREDEFINED')).toBe(false)
    expect(isQuickBooksErp(undefined)).toBe(false)
  })

  it('replaces the internal form on the block settings, where the API and agents read first', () => {
    const { settings } = applyQuickBooksPoMaster(templateBlock(), 'conn-1')
    expect(settings.poMasterSourceType).toBe('quickbooks')
    expect(settings.resource).toBe('QUICKBOOKS')
    expect(settings.formId).toBe('')
    expect(settings.connectorId).toBe('conn-1')
    expect(settings.poMaster).toMatchObject({
      id: 'conn-1',
      sourceType: 'quickbooks',
    })
  })

  it('also points the nested apAgent at QuickBooks and keeps its other settings', () => {
    const { settings } = applyQuickBooksPoMaster(templateBlock(), 'conn-1')
    expect(settings.apAgent).toMatchObject({
      connectorId: 'conn-1',
      formId: '',
      poMasterSourceType: 'quickbooks',
      resource: 'QUICKBOOKS',
      someOtherSetting: 'kept',
    })
    expect(settings.toolType).toBe('ap_agent')
  })
  it('leaves no reference to a PO master form in the real workflow template', () => {
    // The setup's real workflow payload, with the master form id left empty (no form is created for QuickBooks).
    const workflow = JSON.parse(
      JSON.stringify(apSetupPayloads.workflowPayload).replaceAll(
        '{{masterFormId}}',
        '',
      ),
    )
    const apBlocks = workflow.blocks.filter((b: any) => b.type === 'AP_AGENT')
    expect(apBlocks).toHaveLength(1)
    for (const block of apBlocks) applyQuickBooksPoMaster(block, 'conn-1')

    const { settings } = apBlocks[0]
    for (const where of [settings, settings.apAgent]) {
      expect(where.formId).toBe('')
      expect(where.resource).toBe('QUICKBOOKS')
      expect(where.connectorId).toBe('conn-1')
    }
    expect(settings.poMasterSourceType).toBe('quickbooks')
    // Nothing in the saved workflow still says internal form / FORM resource, and no master form is listed.
    const saved = JSON.stringify(workflow)
    expect(saved).not.toContain('"poMasterSourceType":"internal"')
    expect(saved).not.toContain('"resource":"FORM"')
    expect(workflow.masterFormIds).toEqual([])
  })
})
