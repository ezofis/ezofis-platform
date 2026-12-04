/** A signed-in EZOFIS session: the V6 token and the organisation (tenant) it belongs to. */
export interface Session {
  accessToken: string
  /** Epoch milliseconds when the V6 token stops working. */
  expiresAt: number
  tenantId: string
  tenantName: string
  email: string
  userId: string
}

const KEY = 'ezofis.outlook.session'
/** Treat the token as expired a minute early, so a call never starts with a token about to lapse. */
const SKEW_MS = 60_000

export function isExpired(session: Session, now = Date.now()): boolean {
  return session.expiresAt - SKEW_MS <= now
}

export function loadSession(storage: Storage = window.localStorage, now = Date.now()): Session | null {
  try {
    const raw = storage.getItem(KEY)
    if (!raw) return null
    const session = JSON.parse(raw) as Session
    if (!session.accessToken || !session.tenantId || isExpired(session, now)) {
      storage.removeItem(KEY)
      return null
    }
    return session
  } catch {
    storage.removeItem(KEY)
    return null
  }
}

export function saveSession(session: Session, storage: Storage = window.localStorage): void {
  storage.setItem(KEY, JSON.stringify(session))
}

export function clearSession(storage: Storage = window.localStorage): void {
  storage.removeItem(KEY)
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
