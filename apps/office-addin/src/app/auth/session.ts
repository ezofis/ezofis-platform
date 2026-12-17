import { storageKey } from '../host'

/** A signed-in EZOFIS session: the V6 token and the organisation (tenant) it belongs to. */
export interface Session {
  accessToken: string
  /** Epoch milliseconds when the V6 token stops working. */
  expiresAt: number
  tenantId: string
  tenantName: string
  email: string
  userId: string
  /**
   * The organisations this Microsoft account belongs to (EZOFIS's own list, a Sandbox left out by the API). More than one:
   * the panel shows the organisation switcher. Absent in a session saved by an older version (looked up again on open).
   */
  tenants?: SessionTenant[]
}

export interface SessionTenant {
  tenantId: string
  name: string
}

/** True when the account belongs to more than one organisation: the organisation switcher is shown. */
export function hasSeveralOrganisations(session: Session): boolean {
  return (session.tenants?.length ?? 0) > 1
}

/** `ezofis.outlook.session` or `ezofis.word.session`: each add-in keeps its own sign-in. */
const key = () => storageKey('session')
/** Treat the token as expired a minute early, so a call never starts with a token about to lapse. */
const SKEW_MS = 60_000

export function isExpired(session: Session, now = Date.now()): boolean {
  return session.expiresAt - SKEW_MS <= now
}

export function loadSession(storage: Storage = window.localStorage, now = Date.now()): Session | null {
  try {
    const raw = storage.getItem(key())
    if (!raw) return null
    const session = JSON.parse(raw) as Session
    if (!session.accessToken || !session.tenantId || isExpired(session, now)) {
      storage.removeItem(key())
      return null
    }
    return session
  } catch {
    storage.removeItem(key())
    return null
  }
}

export function saveSession(session: Session, storage: Storage = window.localStorage): void {
  storage.setItem(key(), JSON.stringify(session))
}

export function clearSession(storage: Storage = window.localStorage): void {
  storage.removeItem(key())
}

/** The user's display name from the V6 token's `name` claim, or null. The token is not verified here: display only. */
export function displayName(accessToken: string): string | null {
  try {
    const payload = accessToken.split('.')[1]
    if (!payload) return null
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'))
    const claims = JSON.parse(decodeURIComponent(escape(json))) as { name?: unknown }
    return typeof claims.name === 'string' && claims.name.trim() ? claims.name.trim() : null
  } catch {
    return null
  }
}
