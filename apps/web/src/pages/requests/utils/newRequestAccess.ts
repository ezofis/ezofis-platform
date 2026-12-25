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
  initiateBy?: unknown
  toolType?: unknown
  users?: unknown
}

/**
 * A Gmail / Outlook Start step. Its panel has no initiator or user list.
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
  // Anyone who sees an email workflow can also upload the invoice or .eml by
  // hand, whatever user list is still stored on the step.
  if (!startSettings || isEmailStart(startSettings)) return 'new'
  // Portal-only workflows are started from the portal, not here.
  if (isPortalOnlyStart(startSettings)) return 'portal'

  const allowedUsers: unknown[] = Array.isArray(startSettings.users)
    ? startSettings.users
    : []
  if (allowedUsers.length === 0) return 'new'
  if (!userId) return 'none'

  const id = String(userId).toLowerCase()
  return allowedUsers.some((u) => String(u).toLowerCase() === id)
    ? 'new'
    : 'none'
}
