import { useLingui } from '@lingui/react/macro'

/** The words for the result of the goods receipt check, and for the result of one line. */
export default function useReceiptLabels() {
  const { t } = useLingui()
  const results: Record<string, string> = {
    BILLED_MORE: t`Billed more than received`,
    MATCHED: t`Received in full`,
    NO_RECEIPT: t`No receipt found`,
    NOT_NEEDED: t`Not needed`,
    NOT_VERIFIED: t`Check by hand`,
  }
  const lines: Record<string, string> = {
    NO_QUANTITY: t`No quantity on the invoice`,
    NOT_GOODS: t`Not goods`,
    NOT_RECEIVED: t`Not received`,
    RECEIVED: t`Received`,
    SHORT: t`Received less`,
  }
  return {
    lineLabel: (status = '') => lines[status] ?? status,
    resultLabel: (status = '') => results[status] ?? status,
  }
}
