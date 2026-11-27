import { t } from '@lingui/macro'
import showToast from '@/components/base/toast/showToast'

/**
 * Sandbox accounts: while the AP agent runs, it reports these progress messages when an
 * invoice's PO is missing from the purchase order records and it adds one
 * (services/agents app/ap_skills/po_auto_master.py, PROGRESS_PO_*). They are shown as
 * toasts as soon as a poll sees them, once each, and never again when the ticket opens later.
 */
const PO_NOT_FOUND = /^No purchase order found: PO (.+)$/
const PO_GENERATED = /^No PO number on this invoice: generated PO (.+)$/
const PO_ADDED = /^Purchase order added: PO (.+)$/

const shown = new Set<string>()

export const showApPoRecordToast = (
  jobKey: number | string | undefined,
  message: unknown,
) => {
  if (jobKey === undefined || jobKey === null || typeof message !== 'string')
    return
  const text = message.trim()
  const notFound = PO_NOT_FOUND.exec(text)
  const generated = notFound ? null : PO_GENERATED.exec(text)
  const added = notFound || generated ? null : PO_ADDED.exec(text)
  if (!notFound && !generated && !added) return

  const key = `${jobKey}|${text}`
  if (shown.has(key)) return
  shown.add(key)

  if (notFound) {
    const poNumber = notFound[1]
    showToast({
      keepVariant: true,
      message: t`PO ${poNumber} is not in your purchase order records.`,
      toastTitle: t`No purchase order found`,
      variant: 'warning',
    })
  } else if (generated) {
    const poNumber = generated[1]
    showToast({
      keepVariant: true,
      message: t`We generated PO ${poNumber} for it.`,
      toastTitle: t`No PO number on this invoice`,
      variant: 'warning',
    })
  } else if (added) {
    const poNumber = added[1]
    showToast({
      message: t`PO ${poNumber} was added to your purchase order records from this invoice.`,
      toastTitle: t`Purchase order added`,
      variant: 'success',
    })
  }
}
