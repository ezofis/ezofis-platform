import { describe, expect, it } from 'vitest'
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
})
