/**
 * Keeps the AP setup wizard across a same-tab OAuth sign-in (email, ERP, storage).
 *
 * The setup store lives in memory only, and the sign-in leaves the page (see lib/connectorOAuthReturn.ts for
 * why it is not a popup). Right before leaving, the wizard's state is saved here; when this tab loads the
 * page it left from again, the store starts from it. sessionStorage is per tab, so other tabs never see it.
 */

const SNAPSHOT_KEY = 'ezofis.apSetupOAuthSnapshot'

/** A snapshot older than this is ignored (abandoned sign-in). */
const MAX_AGE_MS = 30 * 60 * 1000

type Snapshot<T> = {
  at: number
  returnTo: string
  state: T
}

const currentPath = () => `${window.location.pathname}${window.location.search}`

export const saveApSetupSnapshot = <T>(state: T) => {
  try {
    sessionStorage.setItem(
      SNAPSHOT_KEY,
      JSON.stringify({
        at: Date.now(),
        returnTo: currentPath(),
        state,
      } satisfies Snapshot<T>),
    )
  } catch {
    // storage unavailable: the wizard starts over after the sign-in
  }
}

/**
 * The saved wizard state, when this tab is back on the page the sign-in left from (not on other pages,
 * e.g. /auth, which also loads the store). Read-only: the store can be loaded more than once (Vite dev
 * reloads), and each copy must see it. The step clears it once it has the sign-in result.
 */
export const peekApSetupSnapshot = <T>(): T | null => {
  if (typeof window === 'undefined') return null
  try {
    const raw = sessionStorage.getItem(SNAPSHOT_KEY)
    if (!raw) return null
    const value = JSON.parse(raw) as Snapshot<T>
    if (value.returnTo !== currentPath()) return null
    if (Date.now() - value.at > MAX_AGE_MS) {
      sessionStorage.removeItem(SNAPSHOT_KEY)
      return null
    }
    return value.state
  } catch {
    return null
  }
}

export const clearApSetupSnapshot = () => {
  try {
    sessionStorage.removeItem(SNAPSHOT_KEY)
  } catch {
    // ignore
  }
}
