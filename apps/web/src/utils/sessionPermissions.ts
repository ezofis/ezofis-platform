import type { SessionPermission } from '@/stores/authUserStore'

const PERMISSION_KEY_ALIASES: Record<string, string> = {
  'folder-configuration': 'folder-create',
  'folder-creation': 'folder-create',
  'folders': 'folder',
  'forms': 'form',
  'portals': 'portal',
  'report': 'report',
  'report-builder': 'report-builder',
  'report-builder-settings': 'report-builder',
  'reportbuilder': 'report-builder',
  'reports': 'report',
  'request': 'workflow-inbox',
  'requests': 'workflow-inbox',
  'workflow': 'workflow',
  'workflow-inbox': 'workflow-inbox',
  'workflowinbox': 'workflow-inbox',
  'workflows': 'workflow',
}

export const normalizePermissionKey = (key: string) => {
  const slug = key
    .toLowerCase()
    .trim()
    .replace(/&/g, 'and')
    .replace(/[^\w]+/g, '-')
    .replace(/^-+|-+$/g, '')

  return PERMISSION_KEY_ALIASES[slug] || slug
}

export const isPermissionFlagVisible = (value: unknown): boolean => {
  // Key present with no explicit flag means granted.
  if (value == null || value === '') return true
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value === 1
  const text = String(value).trim().toLowerCase()
  if (!text) return true
  return text === 'true' || text === '1' || text === 'yes'
}

const permissionIdentity = (item: SessionPermission | string): string[] => {
  if (typeof item === 'string') return [item]
  if (!item || typeof item !== 'object') return []
  return [
    item.key,
    item.menu,
    item.name,
    (item as Record<string, unknown>).permissionKey,
    (item as Record<string, unknown>).permission,
    (item as Record<string, unknown>).id,
    (item as Record<string, unknown>).code,
  ].filter(
    (value): value is string =>
      typeof value === 'string' && Boolean(value.trim()),
  )
}

const normalizeRole = (role?: string | null) =>
  String(role || '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, '')

/**
 * The one admin role, Admin: every option and folder action, whatever their keys. "TenantAdmin" is the old name of the
 * same role (sessions signed in before it was merged into Admin), so it counts as Admin too.
 */
export const isAdminRole = (role?: string | null) => {
  const name = normalizeRole(role)
  return name === 'admin' || name === 'tenantadmin' || name === 'administrator'
}

/** Admin and Business User: the roles every workspace starts with. They cannot be deleted. */
export const isDefaultRole = (role?: string | null) =>
  isAdminRole(role) ||
  ['businessuser', 'tenantuser'].includes(normalizeRole(role))

export const isPermissionVisible = (
  permissionKey?: string,
  sessionPermissions?: Array<SessionPermission | string> | null,
  role?: string | null,
): boolean => {
  if (!permissionKey) return true

  const normalizedRole = String(role || '')
    .trim()
    .toLowerCase()
  const isAdmin =
    normalizedRole === 'admin' ||
    normalizedRole === 'administrator' ||
    normalizedRole === 'superadmin'

  if (!sessionPermissions || sessionPermissions.length === 0) return true

  const targetKey = normalizePermissionKey(permissionKey)
  const matchingPermissions = sessionPermissions.filter((item) =>
    permissionIdentity(item).some(
      (value) => normalizePermissionKey(value) === targetKey,
    ),
  )

  if (matchingPermissions.length === 0) {
    if (isAdmin) return true
    return false
  }

  return matchingPermissions.some((item) =>
    isPermissionFlagVisible(typeof item === 'string' ? true : item.visible),
  )
}

export const isAnyPermissionVisible = (
  permissionKeys: string[],
  sessionPermissions?: Array<SessionPermission | string> | null,
  role?: string | null,
): boolean => {
  if (!permissionKeys.length) return true
  return permissionKeys.some((key) =>
    isPermissionVisible(key, sessionPermissions, role),
  )
}
