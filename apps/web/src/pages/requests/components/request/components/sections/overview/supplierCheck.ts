export type SupplierCheck = {
  /** `name`, `tax_id` or `vendor_code` when found in the vendor master. */
  matchedBy: string | null
  mismatches: SupplierMismatch[]
  /** The agent's reason, as stored (English). Empty when none. */
  reason: string
  /** The vendor master entry, when found there. */
  record: SupplierMasterRecord | null
  /** `vendor_master`, `po`, or null when nothing was checked. */
  source: 'po' | 'vendor_master' | null
  state: SupplierCheckState
  /** The raw status, for `other`. */
  status: string
  tone: 'danger' | 'default' | 'success' | 'warning'
}

/**
 * What the Supplier Verification card says, from the AP result's
 * `supplier_validation` block. AP Invoice checks the supplier itself while it
 * runs: in the vendor master the workflow chose (`source: 'vendor_master'`),
 * else against the PO supplier. There is no separate verify step, so the card
 * only shows the stored result.
 */
export type SupplierCheckState =
  /** Found in the vendor master, details agree (or the PO supplier is the same). */
  | 'verified'
  /** Found, but some details differ (or the PO supplier is another company). */
  | 'mismatch'
  /** Found in the vendor master, but not active there. */
  | 'inactive'
  /** Not in the vendor master. */
  | 'not_found'
  /** Another status the agent stored, shown as it is. */
  | 'other'
  /** No result: the workflow chose no vendor master and there was nothing to compare. */
  | 'off'
  /** Not an invoice, or a duplicate: the supplier is not checked. */
  | 'skipped'

export type SupplierMasterRecord = {
  active: boolean | null
  address: string
  name: string
  recordId: string
  taxId: string
  vendorCode: string
}

export type SupplierMismatch = {
  field: string
  invoiceValue: string
  masterValue: string
}

const text = (value: unknown): string =>
  value === null || value === undefined ? '' : String(value).trim()

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null

const STATES: Record<string, SupplierCheckState> = {
  ACTIVE: 'verified',
  INACTIVE: 'inactive',
  MISMATCH: 'mismatch',
  NOT_FOUND: 'not_found',
  VERIFIED: 'verified',
}

const TONES: Record<SupplierCheckState, SupplierCheck['tone']> = {
  inactive: 'danger',
  mismatch: 'warning',
  not_found: 'danger',
  off: 'default',
  other: 'warning',
  skipped: 'default',
  verified: 'success',
}

const mismatches = (raw: unknown): SupplierMismatch[] =>
  (Array.isArray(raw) ? raw : [])
    .map(asRecord)
    .filter((m): m is Record<string, unknown> => !!m)
    .map((m) =>
      // The vendor master check: { field, invoice_value, master_value }. The PO check (and the old AP agent): { invoice_vendor, po_vendor }.
      'field' in m
        ? {
            field: text(m.field),
            invoiceValue: text(m.invoice_value),
            masterValue: text(m.master_value),
          }
        : {
            field: 'name',
            invoiceValue: text(m.invoice_vendor),
            masterValue: text(m.po_vendor),
          },
    )

const masterRecord = (raw: unknown): SupplierMasterRecord | null => {
  const r = asRecord(raw)
  if (!r) return null
  return {
    active: typeof r.active === 'boolean' ? r.active : null,
    address: text(r.address),
    name: text(r.name),
    recordId: text(r.record_id),
    taxId: text(r.tax_id),
    vendorCode: text(r.vendor_code),
  }
}

export const getSupplierCheck = ({
  agentData,
  skipped = false,
}: {
  agentData?: Record<string, unknown> | null
  /** Not an invoice, or a duplicate. */
  skipped?: boolean
}): SupplierCheck => {
  const sv = asRecord(agentData?.supplier_validation)
  const status = text(sv?.status).toUpperCase()
  const fromMaster = text(sv?.source) === 'vendor_master'
  const state: SupplierCheckState = skipped
    ? 'skipped'
    : !status
      ? 'off'
      : (STATES[status] ?? 'other')
  const checked = state !== 'off' && state !== 'skipped'
  const details = asRecord(sv?.validation_details)
  return {
    matchedBy: checked && fromMaster ? text(sv?.matched_by) || null : null,
    mismatches: checked ? mismatches(sv?.mismatch) : [],
    reason: checked ? text(details?.reason) : '',
    record:
      checked && fromMaster ? masterRecord(sv?.vendor_master_record) : null,
    source: checked ? (fromMaster ? 'vendor_master' : 'po') : null,
    state,
    status,
    tone: TONES[state],
  }
}
