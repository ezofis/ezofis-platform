// The server takes formEntryId as an id (GUID). Request rows also carry a
// running number under that name (REQ-1), which fails the whole action.
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function toMoveNextPayload<T extends Record<string, any>>(payload: T) {
  if (payload?.formEntryId === undefined) return payload
  const { formEntryId, ...rest } = payload
  return GUID.test(String(formEntryId)) ? payload : (rest as T)
}

/** The server's own words for a failure, never "[object Object]". */
export function apiErrorText(error: unknown, fallback: string): string {
  const err = error as {
    message?: string
    response?: { data?: string | { error?: string; title?: string } }
  }
  const data = err?.response?.data
  if (typeof data === 'string' && data) return data
  if (data && typeof data === 'object')
    return data.error || data.title || fallback
  return err?.message || fallback
}
