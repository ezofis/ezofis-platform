/** What the Supplier Verification card shows: the AP agent's own vendor-master check when it ran one, else the manual Verify flow. */
export type SupplierCardStatus = 'complete' | 'not_run' | 'pending'

/**
 * The agent checked the supplier against a vendor master (an EZOFIS table or QuickBooks) when its supplier_validation says
 * source "vendor_master". Then its answer (ACTIVE, MISMATCH, NOT_FOUND, INACTIVE) is shown, not "Not Verified".
 */
export function supplierCardStatus(
  agentValidation: unknown,
  manual: SupplierCardStatus,
): SupplierCardStatus {
  const source =
    agentValidation && typeof agentValidation === 'object'
      ? (agentValidation as { source?: unknown; status?: unknown })
      : null
  const agentChecked =
    source?.source === 'vendor_master' && Boolean(source.status)
  return agentChecked && manual === 'not_run' ? 'complete' : manual
}
