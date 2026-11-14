// Role action dimension (Agent Builder, P2-D). A permission category can carry the actions below on top of its on/off switch;
// today only 'agent-builder'. The API stores them per role (users."RoleCategoryActions") and sends them as `actions` on role
// create/update: { "agent-builder": ["view", "edit"] }. Pure helpers, no UI.

export const ROLE_ACTIONS = [
  'view',
  'create',
  'edit',
  'delete',
  'approve',
  'export',
  'manage',
] as const

export type RoleAction = (typeof ROLE_ACTIONS)[number]

/** Categories that take actions. Mirrors PermissionCategoryActionCatalog on the API. */
export const CATEGORIES_WITH_ACTIONS: readonly string[] = ['agent-builder']

export type RoleActionsMap = Record<string, string[]>

export const categoryHasActions = (categoryKey: string) =>
  CATEGORIES_WITH_ACTIONS.includes(categoryKey)

/** Known actions only, de-duplicated, in the fixed order. */
export const normalizeActions = (actions: unknown): RoleAction[] => {
  const given = new Set(
    (Array.isArray(actions) ? actions : []).map((a) =>
      String(a).trim().toLowerCase(),
    ),
  )
  return ROLE_ACTIONS.filter((a) => given.has(a))
}

/** Default for a category that is switched on with no choice made yet: every action (permissive default). */
export const allActions = (): RoleAction[] => [...ROLE_ACTIONS]

export const toggleAction = (
  actions: readonly string[],
  action: string,
): RoleAction[] => {
  const set = new Set(normalizeActions(actions))
  const key = action as RoleAction
  if (set.has(key)) set.delete(key)
  else set.add(key)
  return ROLE_ACTIONS.filter((a) => set.has(a))
}

type RowLike = {
  actions?: string[]
  categoryKey: string
  enabled: boolean
}

/**
 * The `actions` part of the role payload: one entry per enabled category that takes actions (an empty list is sent as is: the
 * category is held with no action). Disabled categories are left out, so the API drops their actions.
 */
export const buildActionsPayload = (rows: RowLike[]): RoleActionsMap => {
  const out: RoleActionsMap = {}
  for (const row of rows) {
    if (!row.enabled || !categoryHasActions(row.categoryKey)) continue
    out[row.categoryKey] = normalizeActions(row.actions ?? allActions())
  }
  return out
}

/** Actions of a role from the role detail response (`actions` object); missing categories are absent. */
export const readRoleActions = (role: object): RoleActionsMap => {
  const raw = (role as { actions?: unknown }).actions
  if (!raw || typeof raw !== 'object') return {}
  const out: RoleActionsMap = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (categoryHasActions(key)) out[key] = normalizeActions(value)
  }
  return out
}

/** One line for the role review step, e.g. "view, edit" or "none". */
export const summarizeActions = (actions: readonly string[] | undefined) => {
  const list = normalizeActions(actions ?? [])
  return list.length ? list.join(', ') : ''
}
