/**
 * The run's step sentences name tables and fields as the agent knows them (po_master, bill_to_address). Show them in words.
 * Only all-lowercase snake_case names are changed, so codes read from a document (ITEM_1, PO-30005) stay as they are.
 */
const KNOWN: Record<string, string> = {
  po_master: 'PO Master',
  same_workflow: 'this workflow',
  this_workflow: 'this workflow',
  vendor_master: 'Vendor Master',
}

export const plainStep = (text: string) =>
  text
    // Why a step failed is written for the agent (field lists, quoted names): the raw record keeps it.
    .replace(/\(did not work: .*\)/s, '(could not be done)')
    .replace(
      /\b[a-z]+(?:_[a-z0-9]+)+\b/g,
      (name) => KNOWN[name] ?? name.replaceAll('_', ' '),
    )
