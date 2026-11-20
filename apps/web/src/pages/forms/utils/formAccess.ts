export type FormAccessRights = {
  canAddEntries: boolean
  canEditForm: boolean
  canViewEntries: boolean
  role: FormAccessRole | null
}

/**
 * Master-form access roles, as returned by the API (`accessRole` on POST /form/all rows and
 * `role` on GET /form/{id}/access). The creator is `owner` and has the same rights as a
 * Coordinator. Non-Master forms have no role (null) and keep full access.
 */
export type FormAccessRole =
  'coordinator' | 'editor' | 'none' | 'owner' | 'viewer'

const ROLES: FormAccessRole[] = [
  'coordinator',
  'editor',
  'none',
  'owner',
  'viewer',
]

export const toFormAccessRole = (value: unknown): FormAccessRole | null => {
  const role = String(value ?? '')
    .trim()
    .toLowerCase()
  return (ROLES as string[]).includes(role) ? (role as FormAccessRole) : null
}

export const getFormAccessRights = (value: unknown): FormAccessRights => {
  const role = toFormAccessRole(value)
  return {
    canAddEntries:
      role === null ||
      role === 'owner' ||
      role === 'coordinator' ||
      role === 'editor',
    canEditForm: role === null || role === 'owner' || role === 'coordinator',
    canViewEntries: role !== 'none',
    role,
  }
}

/** Access rights for a row of the forms list (`accessRole` comes from POST /form/all). */
export const getFormRowAccess = (row: unknown) =>
  getFormAccessRights((row as { accessRole?: unknown } | null)?.accessRole)
