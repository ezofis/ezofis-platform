/**
 * Which Office add-in is running: Outlook or Word. Each entry page sets it once (`setHost` in `src/<host>/main.tsx`)
 * before anything renders. Shared code asks for it where the two add-ins must differ:
 * - local storage keys: both add-ins are served from the same origin, so in a browser they share localStorage.
 *   Outlook keeps its original keys (`ezofis.outlook.…`, testers are signed in with them); Word uses `ezofis.word.…`.
 * - the login history entry (`loggedFrom`), so sign-ins from Outlook and Word can be told apart.
 * - the app's name in sentences ("Your documents, right inside Word").
 */
export type Host = 'outlook' | 'word'

// Outlook is the default: it was the only add-in when the keys were introduced.
let current: Host = 'outlook'

export function setHost(host: Host): void {
  current = host
}

export function getHost(): Host {
  return current
}

/** The Office app's name for sentences: "Outlook" or "Word". */
export function hostName(host: Host = current): string {
  return host === 'word' ? 'Word' : 'Outlook'
}

/** localStorage key for this add-in: `ezofis.<host>.<name>`. Call it when reading or writing, not at module load. */
export function storageKey(name: string, host: Host = current): string {
  return `ezofis.${host}.${name}`
}

/** Recorded in the user's login history (the API stores any short text). */
export function loggedFrom(host: Host = current): string {
  return host.toUpperCase()
}
