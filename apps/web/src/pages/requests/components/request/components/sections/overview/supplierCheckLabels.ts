import type { I18n, MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import type { SupplierCheck } from './supplierCheck'

/** The Supplier Verification card's labels (translated), shared by the card in Overview and SupplierCheckDetails. */
const STATUS: Record<SupplierCheck['state'], MessageDescriptor | null> = {
  inactive: msg`Inactive`,
  mismatch: msg`Mismatch`,
  not_found: msg`Not found`,
  off: msg`Supplier check off`,
  other: null,
  skipped: msg`Not checked`,
  verified: msg`Verified`,
}

export const SUPPLIER_FIELD_LABELS: Record<string, MessageDescriptor> = {
  address: msg`Address`,
  name: msg`Name`,
  tax_id: msg`Tax ID`,
  vendor_code: msg`Vendor code`,
}

/** A label from the helpers below: translated, or the agent's own text as it is (it is not a message id). */
export const supplierText = (i18n: I18n, m: MessageDescriptor | string) =>
  typeof m === 'string' ? m : i18n._(m)

/** The card's status badge: Verified, Mismatch, Inactive, Not found, Supplier check off, Not checked (or the stored status). */
export const supplierStatusMsg = (
  check: SupplierCheck,
): MessageDescriptor | string => STATUS[check.state] ?? check.status

/** The card's one-line value. */
export const supplierValueMsg = (
  check: SupplierCheck,
): MessageDescriptor | string => {
  if (check.state === 'off')
    return msg`No vendor master chosen for this workflow`
  if (check.state === 'skipped') return msg`Not an invoice, or a duplicate`
  const count = check.mismatches.length
  if (check.state === 'mismatch' && count) {
    return count === 1 ? msg`1 detail differs` : msg`${count} details differ`
  }
  if (check.source === 'vendor_master') {
    if (check.state === 'verified') return msg`Matches the vendor master`
    if (check.state === 'not_found') return msg`Not in the vendor master`
    if (check.state === 'inactive') return msg`Inactive in the vendor master`
  }
  if (check.state === 'verified') return msg`Matches the PO supplier`
  return check.reason
}
