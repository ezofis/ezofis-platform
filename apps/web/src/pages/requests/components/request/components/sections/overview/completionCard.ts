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
