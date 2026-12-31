/**
 * Same-tab Gmail / Outlook sign-in for a workflow's Email watch (EZOFIS sign-in), like the folder storage
 * connection: the Email watch panel remembers which workflow the mailbox is for, sends the tab to the
 * provider's sign-in, /auth links the signed-in mailbox to that workflow, then the tab goes back to the
 * workflow, where the panel shows the result. sessionStorage is per tab, so this never leaks into other tabs.
 */

/** connectorType the Email watch panel passes to rememberConnectorOAuthReturn, so /auth knows the sign-in is its. */
export const EMAIL_INTAKE_RETURN = 'EMAIL_INTAKE'

/** Fired when a sign-in made in its own window has finished: read it with peekAnyMailIntakeDone. */
export const MAIL_INTAKE_DONE_EVENT = 'ezofis:mail-intake-done'

const PENDING_KEY = 'ezofis.mailIntakePending'
const DONE_KEY = 'ezofis.mailIntakeDone'

/** A sign-in older than this is ignored (abandoned attempt). */
const MAX_AGE_MS = 30 * 60 * 1000

export type MailIntakeDone = MailIntakePending & {
  /** The new Gmail / Outlook connection, still to be linked to the workflow while `linking` is true. */
  connectorId?: string
  email?: string
  error?: string
  linking?: boolean
  pushError?: null | string
  /** Set once the result popup has shown it, so a page refresh doesn't show the popup again. */
  shown?: boolean
  succeeded: boolean
}

export type MailIntakePending = {
  at: number
  /** The Gmail / Outlook trigger node whose settings were open, reopened on return. */
  nodeId?: string
  provider: MailIntakeProvider
  workflowId: string
}

export type MailIntakeProvider = 'gmail' | 'outlook'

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
    // storage unavailable: the user can connect again from the panel
  }
}

const remove = (key: string) => {
  try {
    sessionStorage.removeItem(key)
  } catch {
    // ignore
  }
}

/** Email watch panel, right before it sends the tab to the sign-in. */
export const rememberMailIntakePending = (
  workflowId: string,
  provider: MailIntakeProvider,
  nodeId?: string,
) => {
  remove(DONE_KEY)
  write(PENDING_KEY, {
    at: Date.now(),
    nodeId,
    provider,
    workflowId,
  } satisfies MailIntakePending)
}

/** For /auth: the workflow the signed-in mailbox is for, removed once read. */
export const takeMailIntakePending = (): MailIntakePending | null => {
  const value = read<MailIntakePending>(PENDING_KEY)
  remove(PENDING_KEY)
  if (!value?.workflowId || Date.now() - value.at > MAX_AGE_MS) return null
  return value
}

/** For /auth: leave the outcome for the Email watch panel after the redirect back. */
export const saveMailIntakeDone = (done: Omit<MailIntakeDone, 'at'>) =>
  write(DONE_KEY, { ...done, at: Date.now() } satisfies MailIntakeDone)

/** For the Email watch: the outcome for this workflow, if the tab just came back from the sign-in. */
export const peekMailIntakeDone = (
  workflowId: string,
): MailIntakeDone | null => {
  const value = read<MailIntakeDone>(DONE_KEY)
  if (
    !value ||
    value.workflowId !== workflowId ||
    Date.now() - value.at > MAX_AGE_MS
  )
    return null
  return value
}

const CALLBACK_PARAMS = [
  'connectorOAuth',
  'connectorId',
  'provider',
  'error',
  'error_description',
]

/**
 * For the workflow page: Google / Microsoft send the tab straight back here with
 * ?connectorOAuth=success&connectorId=… (or an error). Turns that into the result the Email watch shows,
 * then removes those values from the address bar. Does nothing when no Email watch sign-in is pending.
 */
export const consumeMailIntakeCallback = () => {
  const params = new URLSearchParams(window.location.search)
  const outcome = params.get('connectorOAuth')
  if (!outcome) return
  const pending = takeMailIntakePending()
  if (pending) {
    const connectorId = params.get('connectorId')
    if (outcome === 'success' && connectorId)
      saveMailIntakeDone({
        ...pending,
        connectorId,
        linking: true,
        succeeded: false,
      })
    else
      saveMailIntakeDone({
        ...pending,
        error: params.get('error') || 'The sign-in was cancelled or failed.',
        succeeded: false,
      })
  }
  CALLBACK_PARAMS.forEach((key) => params.delete(key))
  const query = params.toString()
  window.history.replaceState(
    window.history.state,
    '',
    `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`,
  )
}

const WATCHFOX_RETURN_KEY = 'ezofis.watchFoxReturned'
const WATCHFOX_PARAMS = [
  'status',
  'provider',
  'connectionId',
  'watchId',
  'watchRecordId',
  'email',
  'tenantId',
  'workflowId',
  'error',
]

export type WatchFoxReturn = {
  at: number
  email?: string
  error?: string
  provider?: string
  succeeded: boolean
}

/**
 * For the workflow page: back from the WatchFox sign-in (…?status=connected&watchRecordId=…). Keeps the outcome for
 * the Email intake card (this tab only), removes those values from the address bar and returns the outcome.
 */
export const consumeWatchFoxReturn = (): WatchFoxReturn | null => {
  const params = new URLSearchParams(window.location.search)
  // React may run this twice in development: the second run finds a clean address bar, so return what the
  // first run saved.
  if (!params.get('watchRecordId') && !params.get('watchId'))
    return peekWatchFoxReturn()
  const result: WatchFoxReturn = {
    at: Date.now(),
    email: params.get('email') || undefined,
    error: params.get('error') || undefined,
    provider: params.get('provider') || undefined,
    succeeded: params.get('status') === 'connected',
  }
  write(WATCHFOX_RETURN_KEY, result)
  WATCHFOX_PARAMS.forEach((key) => params.delete(key))
  const query = params.toString()
  window.history.replaceState(
    window.history.state,
    '',
    `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`,
  )
  return result
}

/** For the Email intake card: forget the WatchFox sign-in once its result has been shown. */
export const clearWatchFoxReturn = () => remove(WATCHFOX_RETURN_KEY)

/** For the Email intake card: whether this tab just came back from WatchFox (without removing it). */
export const peekWatchFoxReturn = (): WatchFoxReturn | null => {
  const value = read<WatchFoxReturn>(WATCHFOX_RETURN_KEY)
  if (!value || Date.now() - value.at > MAX_AGE_MS) return null
  return value
}

/** For the workflow builder: the latest sign-in result in this tab, whatever the workflow, so it can reopen the node. */
export const peekAnyMailIntakeDone = (): MailIntakeDone | null => {
  const value = read<MailIntakeDone>(DONE_KEY)
  if (!value || Date.now() - value.at > MAX_AGE_MS) return null
  return value
}

export const clearMailIntakeDone = () => remove(DONE_KEY)
