export type CompletionCard = {
  /** Sync badge ("Synced"), payment cards only. */
  badge: string | null
  /** "Paid" and "Synced" need proof from the agent data; an End step alone is only "completed". */
  kind: 'completion' | 'payment'
  /** ERP the payment was synced with, only when the data names one. */
  system: string | null
  /** Payment status from the agent, else the End step's own name ("Force Closed"), else "Completed". */
  value: string
}

const text = (value: unknown): string => String(value ?? '').trim()

/**
 * What the last card of a finished request says. It used to say "Paid",
 * "Synced" and "via SAP" for every finished request, because those were the
 * fallbacks, so a Non-Invoice document that was Force Closed to the End block
 * showed as paid and synced with SAP. Now the card shows the status of the End
 * step the request actually reached, and only talks about payment or an ERP
 * when the agent data says so.
 */
export const getCompletionCard = ({
  agentData,
  stage,
  stageType,
}: {
  agentData?: Record<string, unknown> | null
  stage?: unknown
  stageType?: unknown
}): CompletionCard => {
  const paymentStatus = text(
    agentData?.paymentStatus || agentData?.payment_status,
  )
  const erpName = text(agentData?.erpSystem)
  const quickBooks = text(agentData?.poMasterSourceType) === 'quickbooks'
  const system = erpName || (quickBooks ? 'QuickBooks' : '')
  const syncStatus = text(agentData?.paymentSyncStatus)
  const isPayment = Boolean(paymentStatus || syncStatus || system)

  const endName = text(stageType).toUpperCase() === 'END' ? text(stage) : ''

  if (isPayment) {
    return {
      badge: syncStatus || 'Synced',
      kind: 'payment',
      system: system || null,
      value: paymentStatus || endName || 'Completed',
    }
  }
  return {
    badge: null,
    kind: 'completion',
    system: null,
    value: endName || 'Completed',
  }
}

/** The AP Agent decided the document is not an invoice (delivery note, packing list...). */
export const isNonInvoiceDecision = (decision: unknown): boolean =>
  /^non[\s_-]?invoice$/i.test(text(decision))

/**
 * Colour of the PO Matching badge for a normal (not Duplicate, not Non-Invoice)
 * request. It followed "is a PO number present", so a Not Matched request with
 * a PO number showed a green badge. It now follows the decision: green Matched,
 * orange Partially Matched, red Not Matched / Rejected. With no known decision
 * it keeps the old rule (green when a PO was found, orange when not).
 */
export const getPoMatchingTone = (
  decision: unknown,
  poFound: boolean,
): 'danger' | 'success' | 'warning' => {
  const d = text(decision).toUpperCase().replace(/_/g, ' ')
  if (d === 'MATCHED' || d === 'APPROVED') return 'success'
  if (d.startsWith('PARTIAL')) return 'warning'
  if (d === 'NOT MATCHED' || d === 'NO MATCH' || d === 'REJECTED') {
    return 'danger'
  }
  return poFound ? 'success' : 'warning'
}

const toAmount = (value: unknown): number | null => {
  const n = Number.parseFloat(text(value).replace(/[^0-9.-]+/g, ''))
  return Number.isFinite(n) && n !== 0 ? n : null
}

/**
 * PO Matching of a Duplicate invoice. The "Duplicate" decision says nothing
 * about the PO, so it is judged on the PO itself: not found -> not matched;
 * found and the amounts agree (or one is unknown) -> matched; found but the
 * amounts differ -> partially matched.
 */
export const getDuplicatePoMatch = ({
  invoiceAmount,
  poRow,
}: {
  invoiceAmount?: unknown
  poRow?: Record<string, unknown> | null
}): 'matched' | 'not_matched' | 'partial' => {
  const found = Boolean(text(poRow?.['PO Number'] || poRow?.['PO_Number']))
  if (!found) return 'not_matched'
  const poAmount = toAmount(poRow?.['PO Amount'] ?? poRow?.total)
  const invoice = toAmount(invoiceAmount)
  if (poAmount === null || invoice === null) return 'matched'
  return Math.abs(poAmount - invoice) < 0.01 ? 'matched' : 'partial'
}
