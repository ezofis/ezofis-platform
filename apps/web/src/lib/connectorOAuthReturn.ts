/**
 * Same-tab OAuth for storage connectors (OneDrive, Google Drive, GCP).
 *
 * The folder wizard sends the browser to the provider's sign-in in the SAME tab (a popup loses its link to
 * the opener after Microsoft/Google sign-in, so it can neither report back nor close itself). Before leaving,
 * the wizard remembers where it was; the /auth page stores the result and sends the browser back there,
 * and the storage panel picks the result up and selects the new connection. sessionStorage is per tab, so
 * this never leaks into other tabs, and the wizard's own state (also sessionStorage) survives the round trip.
 */

const RETURN_KEY = 'ezofis.connectorOAuthReturn'
const RESULT_KEY = 'ezofis.connectorOAuthResult'

/** A sign-in older than this is ignored on return (abandoned attempt). */
const MAX_AGE_MS = 30 * 60 * 1000

export type ConnectorOAuthResult = {
  at: number
  /** GCP: the bucket name from the sign-in start (see ConnectorOAuthReturn.bucket). */
  bucket?: string
  connectorId?: string
  connectorName?: string
  connectorType: string
  error?: string
  externalAccountEmail?: string
  /**
   * GCP only: the sign-in worked, but EZOFIS could not write to the bucket (the reason). The connection is
   * not usable until the bucket is fixed, so the wizard shows this instead of "connected".
   */
  storageCheckError?: string
  succeeded: boolean
}

export type ConnectorOAuthReturn = {
  at: number
  /** GCP: the bucket the connection was made for, so /auth and the wizard can name it. */
  bucket?: string
  connectorType: string
  returnTo: string
}

const read = <T>(key: string): T | null => {
  try {
    const raw = sessionStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

const write = (key: string, value: unknown) => {
  try {
    sessionStorage.setItem(key, JSON.stringify(value))
  } catch {
    // storage unavailable: the user can still pick the connection by hand
  }
}

const remove = (key: string) => {
  try {
    sessionStorage.removeItem(key)
  } catch {
    // ignore
  }
}

/** Connector codes compare without case or separators (ONE_DRIVE === ONEDRIVE). */
export const sameConnectorType = (a?: string, b?: string) =>
  String(a ?? '')
    .toUpperCase()
    .replace(/[\s_-]+/g, '') ===
  String(b ?? '')
    .toUpperCase()
    .replace(/[\s_-]+/g, '')

/** Called by the wizard right before it sends the tab to the provider's sign-in. */
export const rememberConnectorOAuthReturn = (
  connectorType: string,
  bucket?: string,
) => {
  remove(RESULT_KEY)
  write(RETURN_KEY, {
    at: Date.now(),
    bucket,
    connectorType,
    returnTo: `${window.location.pathname}${window.location.search}`,
  } satisfies ConnectorOAuthReturn)
}

/**
 * For /auth: the page to send this tab back to, if the sign-in started from the wizard in this tab.
 * Read-only (React may run effects twice in development); call clearConnectorOAuthReturn when leaving.
 */
export const peekConnectorOAuthReturn = (): ConnectorOAuthReturn | null => {
  const value = read<ConnectorOAuthReturn>(RETURN_KEY)
  if (
    !value ||
    !value.returnTo?.startsWith('/') ||
    value.returnTo.startsWith('//') ||
    Date.now() - value.at > MAX_AGE_MS
  )
    return null
  return value
}

export const clearConnectorOAuthReturn = () => remove(RETURN_KEY)

/** For /auth: leave the outcome for the wizard to pick up after the redirect back. */
export const saveConnectorOAuthResult = (
  result: Omit<ConnectorOAuthResult, 'at'>,
) =>
  write(RESULT_KEY, {
    ...result,
    at: Date.now(),
  } satisfies ConnectorOAuthResult)

/** For the storage panel: the outcome of a sign-in for this connector type, removed once read. */
export const takeConnectorOAuthResult = (
  connectorType: string,
): ConnectorOAuthResult | null => {
  const value = read<ConnectorOAuthResult>(RESULT_KEY)
  if (!value || !sameConnectorType(value.connectorType, connectorType))
    return null
  remove(RESULT_KEY)
  return Date.now() - value.at > MAX_AGE_MS ? null : value
}
