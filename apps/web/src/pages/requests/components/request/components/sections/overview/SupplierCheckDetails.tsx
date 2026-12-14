import { useLingui } from '@lingui/react/macro'
import type { SupplierCheck } from './supplierCheck'
import { SUPPLIER_FIELD_LABELS } from './supplierCheckLabels'

const Row = ({ label, value }: { label: string; value: string }) => (
  <div className='flex justify-between gap-3 border-b border-[var(--gray-2)] pb-2 last:border-b-0 last:pb-0'>
    <span className='font-medium text-[var(--gray-11)]'>{label}</span>
    <span className='text-right font-semibold break-words text-[var(--gray-13)]'>
      {value || '-'}
    </span>
  </div>
)

/** What the agent found: the vendor master entry, the details that differ, and its reason. Only what is stored, nothing invented. */
export default function SupplierCheckDetails({
  check,
}: {
  check: SupplierCheck
}) {
  const { i18n, t } = useLingui()
  const fieldLabel = (field: string) =>
    SUPPLIER_FIELD_LABELS[field] ? i18n._(SUPPLIER_FIELD_LABELS[field]) : field
  const matchedBy = check.matchedBy ? fieldLabel(check.matchedBy) : ''
  const record = check.record
  const activeText =
    record?.active === true
      ? t`Active`
      : record?.active === false
        ? t`Inactive`
        : ''

  return (
    <div className='grid grid-cols-1 gap-4 md:grid-cols-2'>
      <div className='space-y-3'>
        <h4 className='text-xs font-semibold text-[var(--gray-12)]'>
          {check.source === 'vendor_master'
            ? t`Vendor master entry`
            : t`Checked against the PO supplier`}
        </h4>
        <div className='space-y-2.5 rounded-xl border border-[var(--gray-2)] bg-[var(--gray-2)]/50 p-3.5 text-xs'>
          {record ? (
            <>
              <Row label={t`Name`} value={record.name} />
              <Row label={t`Vendor code`} value={record.vendorCode} />
              <Row label={t`Tax ID`} value={record.taxId} />
              <Row label={t`Address`} value={record.address} />
              {activeText && <Row label={t`Status`} value={activeText} />}
              {matchedBy && <Row label={t`Found by`} value={matchedBy} />}
            </>
          ) : (
            <p className='text-[var(--gray-11)]'>
              {check.source === 'vendor_master'
                ? t`The supplier was not found in the vendor master.`
                : t`No vendor master was chosen for this workflow, so the invoice supplier was compared with the PO supplier.`}
            </p>
          )}
        </div>
      </div>
      <div className='space-y-3'>
        <h4 className='text-xs font-semibold text-[var(--gray-12)]'>
          {t`Details that differ`}
        </h4>
        <div className='space-y-2.5 rounded-xl border border-[var(--gray-2)] bg-[var(--gray-2)]/50 p-3.5 text-xs'>
          {check.mismatches.length ? (
            check.mismatches.map((m) => (
              <div
                className='space-y-1 border-b border-[var(--gray-2)] pb-2 last:border-b-0 last:pb-0'
                key={`${m.field}-${m.invoiceValue}-${m.masterValue}`}
              >
                <div className='font-semibold text-[var(--gray-13)]'>
                  {fieldLabel(m.field)}
                </div>
                <Row label={t`Invoice`} value={m.invoiceValue} />
                <Row
                  value={m.masterValue}
                  label={
                    check.source === 'vendor_master' ? t`Vendor master` : t`PO`
                  }
                />
              </div>
            ))
          ) : (
            <p className='text-[var(--gray-11)]'>{t`None`}</p>
          )}
          {check.reason && (
            <p className='border-t border-[var(--gray-2)] pt-2 text-[var(--gray-12)]'>
              {check.reason}
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
