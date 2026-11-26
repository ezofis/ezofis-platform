const LOADING_STATUS =
  /ANALYZING|FINALIZING|FETCHING|INITIATING|SETTING UP|PREPARING|PROCESSING|PROGRESSING/i

/**
 * The Invoice / PO value in the request header shows a loading bar while an
 * amount may still arrive. Once the agent has given a result (Matched, Not
 * Matched, Duplicate, Non-Invoice...) or the request is finished, an amount
 * that is still empty will not come (a delivery note has none, and a PO that is
 * Not Matched has no PO value), so a dash is shown instead of loading forever.
 */
export const isAmountStillLoading = ({
  completedAtUtc,
  isProcessing,
  status,
}: {
  completedAtUtc?: unknown
  isProcessing?: boolean
  status?: unknown
}): boolean => {
  if (isProcessing) return true
  if (completedAtUtc) return false
  const text = String(status ?? '').trim()
  return !text || LOADING_STATUS.test(text)
}
