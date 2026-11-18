import { useQuery } from '@tanstack/react-query'
import { getRepositorys } from '@/api/v6/folder/folder'
import {
  getGroupMembers,
  getGroupsUncancelled,
  getUsersUncancelled,
} from '@/api/v6/user'
import workflowsApiV6 from '@/api/v6/workflows'
import type { Option } from '@/types/option'
import type { FieldOption } from '../utils/fieldRendering'

/**
 * Options for a select field whose choices come from a "Predefined Lists"
 * source (form builder: optionsType PREDEFINED):
 * - USER (User Directory): the company's users, shown by the chosen detail
 *   (email, username, first name, department, job title or phone), optionally
 *   only the members of chosen groups (listUsersByGroup = group ids; older
 *   forms hold one id or a group name). With groups, a multi-select lists each
 *   group as a header (ticking it selects all its members) followed by its
 *   members; only the members' values are stored.
 * - FOLDER: the company's folders (repositories), by name or ID.
 * - WORKFLOW: the company's workflows, by name or ID.
 * - WORKSPACE: V6 has no workspaces, so nothing is listed.
 * The stored value is the shown text, like the other option sources.
 */

type AnyRecord = Record<string, unknown>

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Builder "What to show for each item" → the user list's JSON field. */
const USER_COLUMNS: Record<string, string[]> = {
  department: ['department'],
  email: ['email'],
  firstName: ['firstName', 'displayName'],
  jobTitle: ['Job Title', 'jobTitle'],
  phoneNumber: ['phoneNo', 'phoneNumber'],
  username: ['userName', 'username'],
}

const text = (value: unknown) =>
  value === undefined || value === null ? '' : String(value).trim()

const pick = (row: AnyRecord, keys: string[]) => {
  for (const key of keys) {
    const value = text(row[key])
    if (value) return value
  }
  return ''
}

const toOptions = (values: string[]): FieldOption[] => {
  const seen = new Set<string>()
  const options: FieldOption[] = []
  for (const value of values) {
    const key = value.toLowerCase()
    if (!value || seen.has(key)) continue
    seen.add(key)
    options.push({ id: value, name: value })
  }
  return options.sort((a, b) => a.name.localeCompare(b.name))
}

/** A chosen group and the values (as shown) of its members. */
export interface PredefinedGroup {
  id: string
  name: string
  values: string[]
}

interface PredefinedData {
  groups: PredefinedGroup[]
  options: FieldOption[]
}

/** listUsersByGroup: a list of group ids, or (older forms) one id or name. */
export const toGroupRefs = (value: unknown): string[] =>
  (Array.isArray(value) ? value : text(value).split(','))
    .map(text)
    .filter(Boolean)

const loadUsers = async (
  column: string,
  groupRefs: string[],
): Promise<PredefinedData> => {
  // Not cancellable: other user fields on the request load the same list at the
  // same time, and a cancelled call would come back empty (0 members matched).
  const users = ((await getUsersUncancelled()).data ||
    []) as unknown as AnyRecord[]
  const keys = USER_COLUMNS[column] || USER_COLUMNS.email
  // Fall back to the email when the chosen detail is empty for a user.
  const valueOf = (u: AnyRecord) => pick(u, keys) || text(u.email)

  if (groupRefs.length === 0) {
    return { groups: [], options: toOptions(users.map(valueOf)) }
  }

  const allGroups = (await getGroupsUncancelled()).data || []
  const groups: PredefinedGroup[] = []
  for (const ref of groupRefs) {
    // The builder stores group ids; older forms may hold the group name.
    const match = allGroups.find((g) =>
      UUID_RE.test(ref)
        ? text(g.id ?? g.groupId).toLowerCase() === ref.toLowerCase()
        : text(g.name).toLowerCase() === ref.toLowerCase(),
    )
    const id = text(match?.id ?? match?.groupId) || ref
    if (!UUID_RE.test(id) || groups.some((g) => g.id === id)) continue
    const members = (await getGroupMembers(id)).data || []
    const memberKeys = new Set(
      members.flatMap((m) =>
        [text(m.id).toLowerCase(), text(m.email).toLowerCase()].filter(Boolean),
      ),
    )
    const values = toOptions(
      users
        .filter(
          (u) =>
            memberKeys.has(text(u.id).toLowerCase()) ||
            memberKeys.has(text(u.email).toLowerCase()),
        )
        .map(valueOf),
    ).map((o) => o.name)
    groups.push({ id, name: text(match?.name) || id, values })
  }

  return {
    groups,
    options: toOptions(groups.flatMap((g) => g.values)),
  }
}

const loadFolders = async (column: string): Promise<FieldOption[]> => {
  const res = await getRepositorys()
  const raw = res?.data
  const list: AnyRecord[] = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.items)
      ? raw.items
      : Array.isArray(raw?.data)
        ? raw.data
        : []
  return toOptions(
    list.map((f) =>
      column === 'id' ? text(f.id) : text(f.name ?? f.repositoryName),
    ),
  )
}

const loadWorkflows = async (column: string): Promise<FieldOption[]> => {
  const res = await workflowsApiV6.getWorkflows()
  const list = (res?.data?.items || []) as unknown as AnyRecord[]
  return toOptions(
    list.map((w) => (column === 'id' ? text(w.id) : text(w.name))),
  )
}

export const usePredefinedFieldOptions = (field: unknown) => {
  const specific = ((field as { settings?: { specific?: AnyRecord } })?.settings
    ?.specific || {}) as AnyRecord
  const enabled = text(specific.optionsType).toUpperCase() === 'PREDEFINED'
  const type = text(specific.predefinedType).toUpperCase() || 'USER'
  const column = text(specific.predefinedColumn)
  const groupRefs = toGroupRefs(specific.listUsersByGroup)

  const { data, isFetching } = useQuery({
    enabled,
    queryKey: ['predefinedFieldOptions', type, column, groupRefs.join(',')],
    staleTime: 60_000,
    queryFn: async (): Promise<PredefinedData> => {
      if (type === 'USER') return loadUsers(column, groupRefs)
      if (type === 'FOLDER')
        return { groups: [], options: await loadFolders(column) }
      if (type === 'WORKFLOW')
        return { groups: [], options: await loadWorkflows(column) }
      return { groups: [], options: [] } // WORKSPACE: V6 has no workspaces.
    },
  })

  return {
    enabled,
    groups: data?.groups ?? NO_GROUPS,
    isLoading: enabled && isFetching,
    options: data?.options ?? NO_OPTIONS,
  }
}

const NO_GROUPS: PredefinedGroup[] = []
const NO_OPTIONS: FieldOption[] = []

const GROUP_PREFIX = 'group:'
const MEMBER_SEP = '::'

/** Row id of a member under a group (a person can sit in several groups). */
const memberRowId = (groupId: string, value: string) =>
  `${GROUP_PREFIX}${groupId}${MEMBER_SEP}${value}`

/**
 * Multi-select rows for chosen groups: each group's header ("select all"),
 * then all its members, indented. A person in several groups is listed under
 * each. A header is ticked when all its members are selected; then only the
 * group gets a chip. Each selected person gets one chip.
 */
export const groupedMultiSelect = (
  groups: PredefinedGroup[],
  selected: Option[],
  describeGroup: (count: number) => string,
) => {
  const chosen = new Set(selected.map((o) => String(o.id)))
  const rows: Option[] = []
  const value: Option[] = []
  const covered = new Set<string>()
  for (const group of groups) {
    if (group.values.length && group.values.every((v) => chosen.has(v))) {
      group.values.forEach((v) => covered.add(v))
    }
  }
  const chipped = new Set<string>()
  for (const group of groups) {
    const header = {
      description: describeGroup(group.values.length),
      iconKey: 'tabler:users-group',
      id: `${GROUP_PREFIX}${group.id}`,
      name: group.name,
    } as Option
    rows.push(header)
    if (group.values.length && group.values.every((v) => chosen.has(v))) {
      value.push(header)
    }
    for (const member of group.values) {
      const row = {
        id: memberRowId(group.id, member),
        indent: true,
        name: member,
      } as Option
      rows.push(row)
      if (!chosen.has(member)) continue
      // One chip per person, none when their whole group is selected.
      const hideChip = covered.has(member) || chipped.has(member)
      chipped.add(member)
      value.push(hideChip ? ({ ...row, hideChip: true } as Option) : row)
    }
  }
  return { rows, value }
}

/**
 * New stored values after a change in the grouped list: ticking a group adds
 * all its members, unticking it removes them; a member row toggles that
 * person (in every group they are listed under).
 */
export const applyGroupedChange = (
  groups: PredefinedGroup[],
  before: Option[],
  after: Option[],
  current: string[],
): string[] => {
  const prev = new Set(before.map((o) => String(o.id)))
  const next = new Set(after.map((o) => String(o.id)))
  const values = new Set(current)
  const resolve = (id: string): string[] => {
    if (!id.startsWith(GROUP_PREFIX)) return [id]
    const rest = id.slice(GROUP_PREFIX.length)
    const sep = rest.indexOf(MEMBER_SEP)
    if (sep >= 0) return [rest.slice(sep + MEMBER_SEP.length)]
    return groups.find((g) => g.id === rest)?.values ?? []
  }
  for (const id of prev) {
    if (!next.has(id)) resolve(id).forEach((v) => values.delete(v))
  }
  for (const id of next) {
    if (!prev.has(id)) resolve(id).forEach((v) => values.add(v))
  }
  return [...values]
}
