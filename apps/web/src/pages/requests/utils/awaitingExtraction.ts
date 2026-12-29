/** How long after a request starts its extracted values may still be on the way. */
export const EXTRACTION_WAIT_MS = 2 * 60 * 1000

/**
 * The AP agent's verdict can reach the page before the values it read from the
 * invoice. Until they arrive the request must not look finished. The wait is
 * limited by the request's age, so an old request with no values stays as is.
 */
export const isAwaitingExtraction = ({
  createdAt,
  hasDecision,
  hasValues,
  now,
}: {
  createdAt: unknown
  hasDecision: boolean
  hasValues: boolean
  now: number
}): boolean => {
  if (!hasDecision || hasValues || !createdAt) return false
  const text = String(createdAt)
  // The API's UTC times may come without a zone.
  const started = Date.parse(
    /(z|[+-]\d\d:?\d\d)$/i.test(text) ? text : `${text}Z`,
  )
  return Number.isFinite(started) && now - started < EXTRACTION_WAIT_MS
}
