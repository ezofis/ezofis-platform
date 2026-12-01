/*
 * With QuickBooks as the ERP the purchase orders live in QuickBooks, so the setup has no PO master form: none is created,
 * no demo data is loaded, and the AP agent block must say QuickBooks in the places the API and the agents service read
 * first. They read the block's own settings (`poMasterSourceType`, `formId`, `connectorId`) before the nested `apAgent`
 * ones, so writing only `apAgent` left the template's values ("internal" and the new master form) in charge.
 * The keys and values are the ones the workflow designer writes when QuickBooks is picked as the PO source.
 */

/** True when the ERP chosen in the setup is QuickBooks. */
export const isQuickBooksErp = (system?: string) => system === 'QuickBooks'

/** Points an AP_AGENT block at QuickBooks (block settings first, nested `apAgent` as well). */
export const applyQuickBooksPoMaster = (block: any, connectorId: string) => {
  block.settings = {
    ...block.settings,
    apAgent: {
      ...block.settings?.apAgent,
      connectorId,
      formId: '',
      poMasterSourceType: 'quickbooks',
      resource: 'QUICKBOOKS',
    },
    connectorId,
    formId: '',
    poMaster: {
      id: connectorId,
      name: 'QuickBooks PO Master',
      sourceType: 'quickbooks',
    },
    poMasterSourceType: 'quickbooks',
    resource: 'QUICKBOOKS',
  }
  return block
}
