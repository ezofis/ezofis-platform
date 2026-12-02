export type ShareRecipientKind = 'guest' | 'member' | 'new-user'

/** A user-list entry that is an external (share) guest rather than a real member of the tenant. */
export const isExternalUserRecord = (user: Record<string, unknown>) =>
  [user.role, user.roleName, user.userRole, user.userType, user.type].some(
    (value) => typeof value === 'string' && /external/i.test(value),
  )

/**
 * What a recipient is to this organization:
 * - member: in the user list as a real user
 * - guest: an external user (in the list as ExternalUser; signs in with a one-time code, link expires)
 * - new-user: not in the list at all (can be added as a user, or shared with as a guest)
 */
export const classifyRecipient = (
  email: string,
  memberEmails: ReadonlySet<string>,
  externalEmails?: ReadonlySet<string>,
): ShareRecipientKind => {
  const normalized = email.trim().toLowerCase()
  if (externalEmails?.has(normalized)) return 'guest'
  return memberEmails.has(normalized) ? 'member' : 'new-user'
}

/** Date input value (yyyy-mm-dd) for today + days, in local time. */
export const dateInputValue = (date: Date) => {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

export const defaultGuestExpiry = () => {
  const date = new Date()
  date.setDate(date.getDate() + 30)
  return dateInputValue(date)
}

export const maxGuestExpiry = () => {
  const date = new Date()
  date.setDate(date.getDate() + 365)
  return dateInputValue(date)
}

export const minGuestExpiry = () => {
  const date = new Date()
  date.setDate(date.getDate() + 1)
  return dateInputValue(date)
}

/** yyyy-mm-dd (local) → end of that day as an ISO string, for the API. */
export const expiryToIso = (value: string) => {
  const [year, month, day] = value.split('-').map(Number)
  if (!year || !month || !day) return undefined
  return new Date(year, month - 1, day, 23, 59, 0).toISOString()
}

/** ISO string → yyyy-mm-dd (local), for a date input. */
export const isoToDateInput = (value?: string) => {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : dateInputValue(date)
}
