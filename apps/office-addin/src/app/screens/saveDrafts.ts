import { storageKey } from '../host'
import type { AfterSave } from './SaveParts'

// Save drafts (Outlook and Word): what the user has filled in so far, kept on this computer until the item is saved or
// the draft is discarded. One per account, EZOFIS organisation and item (email or document), so switching tabs, emails or windows (all
// windows of Outlook on the web share this storage), or reopening the add-in, brings the form back as it was.
// Partial values are kept as they are: required fields may be empty; Save checks them as before.

export interface StoredDraft {
  repoId: string
  values: Record<string, string>
  /** Which items are ticked, by item key ('email' or the attachment id). */
  on: Record<string, boolean>
  after: AfterSave
  /** Fields EZOFIS AI filled, so they keep their marker. */
  aiFilled: string[]
  aiFolder: boolean
  /** EZOFIS AI already read this item: its result is in the values, so it is not asked (and paid for) again. */
  aiDone?: boolean
  /** Word: save as a new version of the EZOFIS document it came from, or as a separate document. */
  saveAs?: 'version' | 'separate'
  /** When it was last saved (ms). */
  at: number
}

export interface DraftScope {
  /** The account's address (Outlook's mailbox, or the EZOFIS user in Word). */
  account: string
  tenantId: string
  /** The item: an email's Internet Message-ID (else Outlook's item id), or the document's address. */
  messageId: string
}

/** Drafts not touched for this long are removed. */
export const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000

const PREFIX = () => storageKey('draft.')

function key({ account, tenantId, messageId }: DraftScope): string {
  return `${PREFIX()}${encodeURIComponent(account.toLowerCase() || 'unknown')}|${tenantId}|${encodeURIComponent(messageId)}`
}

export function loadDraft(scope: DraftScope): StoredDraft | null {
  if (!scope.messageId) return null
  try {
    const raw = window.localStorage.getItem(key(scope))
    if (!raw) return null
    const d = JSON.parse(raw) as StoredDraft
    if (!d || typeof d.repoId !== 'string' || typeof d.values !== 'object' || Date.now() - d.at > DRAFT_MAX_AGE_MS) return null
    return d
  } catch {
    return null
  }
}

/** Saves the draft (and removes old ones). False when storage is blocked or full. */
export function saveDraft(scope: DraftScope, draft: Omit<StoredDraft, 'at'>, now = Date.now()): boolean {
  if (!scope.messageId) return false
  try {
    pruneDrafts(now)
    window.localStorage.setItem(key(scope), JSON.stringify({ ...draft, at: now }))
    return true
  } catch {
    return false
  }
}

export function clearDraft(scope: DraftScope): void {
  try {
    window.localStorage.removeItem(key(scope))
  } catch {
    // Storage blocked: nothing was kept either.
  }
}

/** Removes drafts older than DRAFT_MAX_AGE_MS, or unreadable ones. */
export function pruneDrafts(now = Date.now()): void {
  const prefix = PREFIX()
  for (let i = window.localStorage.length - 1; i >= 0; i--) {
    const k = window.localStorage.key(i)
    if (!k?.startsWith(prefix)) continue
    try {
      const d = JSON.parse(window.localStorage.getItem(k) ?? '') as StoredDraft
      if (now - d.at > DRAFT_MAX_AGE_MS) window.localStorage.removeItem(k)
    } catch {
      window.localStorage.removeItem(k)
    }
  }
}
