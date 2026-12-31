import { isPortalOnlyStart } from '@/pages/portal/helpers/portalWorkflowAccess'

/**
 * What the Requests page offers for starting a request, decided by the
 * workflow's Start step: the "New" button, "Start from portal", or nothing.
 */
export type NewRequestAccess = 'new' | 'portal' | 'none'

const EMAIL_TOOL_TYPES = ['gmail', 'outlook']

/** Document Approval requests are started from a document, not "+ New". */
export const isStartedFromDocument = (workflowName: unknown): boolean =>
  String(workflowName || '')
    .trim()
    .toLowerCase() === 'document approval'

/** The fields of a Start step's settings that decide this. */
export type StartSettings = {
  allowPortalUsers?: boolean
  /** "All users" is picked: no ids are stored in `users`. */
  allUsers?: unknown
  initiateBy?: unknown
  /** Email start: who may connect their own mailbox ('all', or 'selected' from `users`). */
  mailboxAccess?: unknown
  toolType?: unknown
  /** Email start: who may upload by hand: 'selected' (`users`), 'none', or anyone when unset. */
  uploadAccess?: unknown
  users?: unknown
}

/**
 * A Gmail / Outlook Start step.
 * `mailInitiate` is not a sign of it: every saved Start step has one.
 */
export const isEmailStart = (settings?: StartSettings): boolean => {
  if (!settings) return false
  if (EMAIL_TOOL_TYPES.includes(String(settings.toolType || '').toLowerCase()))
    return true
  return (
    Array.isArray(settings.initiateBy) &&
    settings.initiateBy.some(
      (mode: unknown) => String(mode).toUpperCase() === 'EMAIL',
    )
  )
}

export const getNewRequestAccess = (
  startSettings: StartSettings | undefined,
  userId: unknown,
): NewRequestAccess => {
  if (!startSettings) return 'new'
  // Anyone who sees an email workflow can also upload the invoice or .eml by
  // hand, unless its Email step names the people. A user list stored on an
  // older step is not such a choice and is ignored.
  const email = isEmailStart(startSettings)
  if (email && startSettings.uploadAccess === 'none') return 'none'
  if (email && startSettings.uploadAccess !== 'selected') return 'new'
  // Portal-only workflows are started from the portal, not here.
  if (!email && isPortalOnlyStart(startSettings)) return 'portal'

  if (!email && startSettings.allUsers === true) return 'new'

  const allowedUsers: unknown[] = Array.isArray(startSettings.users)
    ? startSettings.users
    : []
  // "Only these people" with nobody picked means nobody, not everyone.
  if (allowedUsers.length === 0) return email ? 'none' : 'new'
  if (!userId) return 'none'

  const id = String(userId).toLowerCase()
  return allowedUsers.some((u) => String(u).toLowerCase() === id)
    ? 'new'
    : 'none'
}

/** Whether this user may connect their own mailbox to the workflow (the server checks it again). */
export const canConnectMailbox = (
  startSettings: null | StartSettings | undefined,
  userId: null | string | undefined,
) => {
  if (startSettings?.mailboxAccess === 'all') return true
  if (startSettings?.mailboxAccess !== 'selected' || !userId) return false
  const users = Array.isArray(startSettings.users) ? startSettings.users : []
  return users.some((user) => {
    const id =
      typeof user === 'object' && user ? (user as { id?: unknown }).id : user
    return String(id).toLowerCase() === String(userId).toLowerCase()
  })
}
