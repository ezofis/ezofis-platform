import { describe, expect, it } from 'vitest'
import { getSupplierCheck } from './supplierCheck'

const master = (sv: Record<string, unknown>) => ({
  supplier_validation: { source: 'vendor_master', ...sv },
})

describe('getSupplierCheck', () => {
  it('is off when the AP result has no supplier status (no vendor master chosen)', () => {
    const got = getSupplierCheck({
      agentData: {
        supplier_validation: {
          mismatch: [],
          status: null,
          validation_details: { reason: 'No PO or vendor master available.' },
        },
      },
    })
    expect(got).toMatchObject({
      reason: '',
      source: null,
      state: 'off',
      tone: 'default',
    })
    expect(getSupplierCheck({ agentData: null }).state).toBe('off')
  })

  it('is skipped for a non-invoice or a duplicate, whatever is stored', () => {
    const got = getSupplierCheck({
      agentData: master({ status: 'ACTIVE' }),
      skipped: true,
    })
    expect(got).toMatchObject({
      record: null,
      state: 'skipped',
      tone: 'default',
    })
  })

  it('shows a vendor master match with the entry it found', () => {
    const got = getSupplierCheck({
      agentData: master({
        matched_by: 'vendor_code',
        mismatch: [],
        status: 'ACTIVE',
        validation_details: {
          reason:
            'Supplier found in the vendor master; the invoice details agree.',
        },
        vendor_master_match: true,
        vendor_master_record: {
          active: true,
          address: '1 Example Road',
          name: 'Example Supplies Ltd',
          record_id: '7',
          tax_id: '123',
          vendor_code: 'VND001',
        },
      }),
    })
    expect(got).toMatchObject({
      matchedBy: 'vendor_code',
      source: 'vendor_master',
      state: 'verified',
      tone: 'success',
    })
    expect(got.record).toEqual({
      active: true,
      address: '1 Example Road',
      name: 'Example Supplies Ltd',
      recordId: '7',
      taxId: '123',
      vendorCode: 'VND001',
    })
  })

  it('lists the fields that differ', () => {
    const got = getSupplierCheck({
      agentData: master({
        mismatch: [
          { field: 'tax_id', invoice_value: '123', master_value: '999' },
        ],
        status: 'MISMATCH',
      }),
    })
    expect(got.state).toBe('mismatch')
    expect(got.tone).toBe('warning')
    expect(got.mismatches).toEqual([
      { field: 'tax_id', invoiceValue: '123', masterValue: '999' },
    ])
  })

  it('maps inactive and not found to danger', () => {
    expect(
      getSupplierCheck({ agentData: master({ status: 'INACTIVE' }) }),
    ).toMatchObject({ state: 'inactive', tone: 'danger' })
    const missing = getSupplierCheck({
      agentData: master({ status: 'NOT_FOUND', vendor_master_record: null }),
    })
    expect(missing).toMatchObject({
      record: null,
      state: 'not_found',
      tone: 'danger',
    })
  })

  it('keeps the PO supplier check of the old AP agent and of AP Invoice without a vendor master', () => {
    const got = getSupplierCheck({
      agentData: {
        supplier_validation: {
          mismatch: [
            {
              invoice_vendor: 'Other Trading Co',
              po_vendor: 'Example Supplies Ltd',
            },
          ],
          status: 'MISMATCH',
          validation_details: {
            reason:
              "Invoice vendor 'Other Trading Co' does not match PO vendor 'Example Supplies Ltd'.",
          },
          vendor_master_match: null,
        },
      },
    })
    expect(got).toMatchObject({ record: null, source: 'po', state: 'mismatch' })
    expect(got.mismatches).toEqual([
      {
        field: 'name',
        invoiceValue: 'Other Trading Co',
        masterValue: 'Example Supplies Ltd',
      },
    ])
    expect(
      getSupplierCheck({
        agentData: { supplier_validation: { status: 'BLOCKED' } },
      }),
    ).toMatchObject({
      state: 'other',
      status: 'BLOCKED',
      tone: 'warning',
    })
  })
})
