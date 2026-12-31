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

/*
 * New-tab sign-in. The provider's sign-in opens in a new tab and this page stays as it is. After
 * Microsoft/Google sign-in the new tab has lost its link to this page (window.opener is gone), so the
 * result goes back through localStorage, which all tabs of this site share: /auth writes it (and
 * announces it on a BroadcastChannel), and the page that started the sign-in picks it up. The id in the
 * return URL (/auth?signInTab=…) tells /auth that this is such a sign-in and which one.
 */

const TAB_PENDING_PREFIX = 'ezofis.connectorSignInTab:'
const TAB_RESULT_PREFIX = 'ezofis.connectorSignInTabResult:'
/** sessionStorage: the sign-ins this tab started, so another open tab of the app does not take them. */
const TAB_MINE_KEY = 'ezofis.connectorSignInTabMine'
const TAB_CHANNEL = 'ezofis-connector-signin'

export type ConnectorSignInTab = {
  at: number
  bucket?: string
  connectorType: string
}

const readLocal = <T>(key: string): T | null => {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

const writeLocal = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // storage unavailable: the user can still pick the connection by hand
  }
}

const removeLocal = (key: string) => {
  try {
    localStorage.removeItem(key)
  } catch {
    // ignore
  }
}

const readMine = (): string[] => read<string[]>(TAB_MINE_KEY) ?? []

const newId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`

/**
 * Call straight from the click (before any await), or the browser blocks it. The tab stays blank until
 * sendSignInTab gives it the sign-in address. Null when the browser blocked it: sign in in this tab instead.
 * `features` (window.open's) makes it a separate window.
 */
export const openSignInTab = (features?: string): Window | null => {
  try {
    return window.open('', '_blank', features)
  } catch {
    return null
  }
}

/** Starts a new-tab sign-in: returns its id and the return URL to pass to the API as successRedirectUrl. */
export const prepareSignInTab = (connectorType: string, bucket?: string) => {
  const id = newId()
  writeLocal(`${TAB_PENDING_PREFIX}${id}`, {
    at: Date.now(),
    bucket,
    connectorType,
  } satisfies ConnectorSignInTab)
  write(TAB_MINE_KEY, [...readMine(), id])
  return {
    id,
    successRedirectUrl: `${window.location.origin}/auth?signInTab=${encodeURIComponent(id)}`,
  }
}

/** Sends the opened tab to the sign-in. False when the tab is gone (closed or blocked). */
export const sendSignInTab = (tab: Window | null, url: string) => {
  if (!tab || tab.closed) return false
  tab.location.href = url
  return true
}

/** Gives up a prepared sign-in (the API call failed, or the tab was blocked). */
export const cancelSignInTab = (tab: Window | null, id: string) => {
  removeLocal(`${TAB_PENDING_PREFIX}${id}`)
  write(
    TAB_MINE_KEY,
    readMine().filter((item) => item !== id),
  )
  try {
    if (tab && !tab.closed) tab.close()
  } catch {
    // ignore
  }
}

/** For /auth: the new-tab sign-in with this id, if it was started (and not abandoned long ago). */
export const peekSignInTab = (id?: string): ConnectorSignInTab | null => {
  if (!id) return null
  const value = readLocal<ConnectorSignInTab>(`${TAB_PENDING_PREFIX}${id}`)
  if (!value || Date.now() - value.at > MAX_AGE_MS) return null
  return value
}

/** For /auth: hands the outcome to the page that started the sign-in. */
export const finishSignInTab = (
  id: string,
  result: Omit<ConnectorOAuthResult, 'at' | 'bucket' | 'connectorType'>,
) => {
  const pending = peekSignInTab(id)
  if (!pending) return
  writeLocal(`${TAB_RESULT_PREFIX}${id}`, {
    ...result,
    at: Date.now(),
    bucket: pending.bucket,
    connectorType: pending.connectorType,
  } satisfies ConnectorOAuthResult)
  removeLocal(`${TAB_PENDING_PREFIX}${id}`)
  try {
    const channel = new BroadcastChannel(TAB_CHANNEL)
    channel.postMessage({ id })
    channel.close()
  } catch {
    // older browser: the storage event and the focus check still pick it up
  }
}

/** For the page that started the sign-in: the outcome for this connector type, removed once read. */
export const takeSignInTabResult = (
  connectorType: string,
): ConnectorOAuthResult | null => {
  for (const id of readMine()) {
    const value = readLocal<ConnectorOAuthResult>(`${TAB_RESULT_PREFIX}${id}`)
    if (!value || !sameConnectorType(value.connectorType, connectorType))
      continue
    removeLocal(`${TAB_RESULT_PREFIX}${id}`)
    write(
      TAB_MINE_KEY,
      readMine().filter((item) => item !== id),
    )
    return Date.now() - value.at > MAX_AGE_MS ? null : value
  }
  return null
}

/**
 * Calls onResult when a new-tab sign-in this page started for this connector type finishes: on the
 * BroadcastChannel message, on the storage event, and when this tab gets focus again (in case both were
 * missed).
 */
export const watchSignInTabResults = (
  connectorType: string,
  onResult: (result: ConnectorOAuthResult) => void,
) => {
  const check = () => {
    const result = takeSignInTabResult(connectorType)
    if (result) onResult(result)
  }
  let channel: BroadcastChannel | null = null
  try {
    channel = new BroadcastChannel(TAB_CHANNEL)
    channel.onmessage = check
  } catch {
    channel = null
  }
  const onStorage = (event: StorageEvent) => {
    if (event.key?.startsWith(TAB_RESULT_PREFIX)) check()
  }
  window.addEventListener('storage', onStorage)
  window.addEventListener('focus', check)
  check()
  return () => {
    channel?.close()
    window.removeEventListener('storage', onStorage)
    window.removeEventListener('focus', check)
  }
}
