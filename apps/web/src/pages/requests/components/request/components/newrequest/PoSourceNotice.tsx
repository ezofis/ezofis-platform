import { useLingui } from '@lingui/react/macro'
import Button from '@/components/base/button/Button'
import Icon from '@/components/base/icon/Icon'

interface Props {
  /** Whether this user may save the workflow, which linking a PO source does. */
  canLink: boolean
  inSandbox: boolean
  isLoadingDemo: boolean
  /** Nothing is linked, as opposed to a linked PO master with no entries. */
  isMissing: boolean
  isOpening: boolean
  onDemoData: () => void
  /** Opens the workflow (nothing linked) or the PO master's entries. */
  onOpen: () => void
  onSetUpTable: () => void
}

/** Why invoices cannot be uploaded yet, with the ways to fix it in one row under the text. */
export default function PoSourceNotice({
  canLink,
  inSandbox,
  isLoadingDemo,
  isMissing,
  isOpening,
  onDemoData,
  onOpen,
  onSetUpTable,
}: Props) {
  const { t } = useLingui()
  const busy = isLoadingDemo || isOpening
  const showActions = !isMissing || canLink

  return (
    <div
      className='flex items-start gap-3 rounded-xl border border-primary-4 bg-primary-2 px-4 py-3'
      role='status'
    >
      <Icon
        className='mt-0.5 size-5 shrink-0 text-primary-9'
        name='lucide:info'
      />
      <div className='min-w-0 flex-1'>
        <p className='text-13/5 font-semibold text-gray-13'>
          {isMissing
            ? t`Link a PO table or QuickBooks first`
            : t`PO master data needs to be set up first`}
        </p>
        <p className='text-12/4 text-gray-11'>
          {isMissing
            ? canLink
              ? t`Invoices are matched to purchase orders. Set up a PO table from your file, or connect QuickBooks.`
              : t`Invoices are matched to purchase orders. Ask your admin to link a PO table or QuickBooks.`
            : inSandbox
              ? t`Add demo PO data to try the sample invoices, or import your own PO file.`
              : t`Invoices are checked against your purchase orders. Import your PO master file or add entries, then upload the invoice again.`}
        </p>

        {showActions && (
          <div className='mt-3 flex flex-wrap items-center gap-2'>
            {isMissing ? (
              <>
                <Button
                  disabled={busy}
                  icon='lucide:table-2'
                  label={t`Set up PO table`}
                  onClick={onSetUpTable}
                />
                <Button
                  color='gray'
                  disabled={busy && !isOpening}
                  icon='lucide:plug'
                  label={t`Connect QuickBooks`}
                  loading={isOpening}
                  variant='outline'
                  onClick={onOpen}
                />
              </>
            ) : (
              <Button
                disabled={busy && !isOpening}
                label={t`Add purchase orders`}
                loading={isOpening}
                suffixIcon='lucide:arrow-right'
                onClick={onOpen}
              />
            )}
            {inSandbox && (
              <Button
                color='gray'
                disabled={busy && !isLoadingDemo}
                icon='tabler:database-search'
                label={t`Use demo data`}
                loading={isLoadingDemo}
                variant='outline'
                onClick={onDemoData}
              />
            )}
          </div>
        )}
      </div>
    </div>
  )
}
