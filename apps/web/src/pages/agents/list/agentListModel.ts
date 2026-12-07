import type {
  AgentLifecycleStatus,
  AgentOverviewItem,
} from '@/api/v6/agentLifecycle'
import type { BadgeColor } from '@/components/base/Badge'
import {
  matchesCategoryFilterValue,
  matchesDateRangeValue,
} from '@/utils/filterUtils'

/**
 * What the Status column and the Status filter show. One word per agent:
 * an archived agent is Archived, then the server's "needs attention" wins,
 * then a live agent with changes waiting is "Unpublished changes".
 */
export type AgentDisplayStatus =
  'archived' | 'attention' | 'draft' | 'live' | 'unpublished'

/** Column / filter ids of the list, in one place. */
export type AgentFilterId = 'lastRun' | 'name' | 'owner' | 'status' | 'type'

export interface AgentSort {
  desc: boolean
  id: string
}

export type AgentType = 'custom' | 'ezofis'

export const agentDisplayStatus = (
  a: AgentOverviewItem,
): AgentDisplayStatus => {
  if (a.status === 'archived') return 'archived'
  // Server decision (`needsAttention`); the browser never recomputes it.
  if (a.needsAttention) return 'attention'
  if (a.status === 'live_changes_waiting') return 'unpublished'
  return a.status === 'live' ? 'live' : 'draft'
}

export const displayStatusColor: Record<AgentDisplayStatus, BadgeColor> = {
  archived: 'gray',
  attention: 'red',
  draft: 'orange',
  live: 'green',
  unpublished: 'yellow',
}

/** Badge colour for an agent's lifecycle status (used on the agent page header). */
export const statusColor = (
  s: AgentLifecycleStatus,
): 'gray' | 'green' | 'orange' | 'yellow' =>
  s === 'live'
    ? 'green'
    : s === 'live_changes_waiting'
      ? 'yellow'
      : s === 'archived'
        ? 'gray'
        : 'orange'

/** Released or owned by EZOFIS, or built by the account's own people. */
export const agentType = (a: AgentOverviewItem): AgentType =>
  a.managed || a.owner?.trim().toLowerCase() === 'ezofis' ? 'ezofis' : 'custom'

/**
 * Display filter only. Archived agents stay out of the list unless the Status
 * filter asks for them. `filters` holds the serialized values CustomFilter keeps.
 */
export const filterAgents = (
  items: AgentOverviewItem[],
  filters: Record<string, string>,
  query: string,
): AgentOverviewItem[] => {
  const q = query.trim().toLowerCase()
  const wantsArchived = (filters.status ?? '').split('|').includes('archived')
  return items.filter((a) => {
    const status = agentDisplayStatus(a)
    if (status === 'archived' && !wantsArchived) return false
    if (filters.name && !matchesCategoryFilterValue(a.name, filters.name))
      return false
    if (filters.status && !matchesCategoryFilterValue(status, filters.status))
      return false
    if (filters.type && !matchesCategoryFilterValue(agentType(a), filters.type))
      return false
    if (
      filters.owner &&
      !matchesCategoryFilterValue(a.owner ?? '', filters.owner)
    )
      return false
    if (filters.lastRun && !matchesDateRangeValue(a.lastRunAt, filters.lastRun))
      return false
    return `${a.name} ${a.purpose} ${a.owner ?? ''}`.toLowerCase().includes(q)
  })
}

const sortValue = (
  a: AgentOverviewItem,
  id: string,
): null | number | string => {
  switch (id) {
    case 'description':
      return a.purpose || null
    case 'lastRun':
      return a.lastRunAt ? new Date(a.lastRunAt).getTime() : null
    case 'name':
      return a.name.toLowerCase()
    case 'owner':
      return a.owner?.toLowerCase() || null
    case 'reviewRate':
      return a.reviewRate ?? null
    case 'status':
      return agentDisplayStatus(a)
    case 'version':
      return a.latestVersion ?? null
    default:
      return null
  }
}

/** The table sorts by hand (the data table is in manual-sorting mode). Empty values go last. */
export const sortAgents = (
  items: AgentOverviewItem[],
  sort: AgentSort[],
): AgentOverviewItem[] => {
  if (sort.length === 0) return items
  return [...items].sort((x, y) => {
    for (const { desc, id } of sort) {
      const a = sortValue(x, id)
      const b = sortValue(y, id)
      if (a === b) continue
      if (a === null) return 1
      if (b === null) return -1
      const result = a < b ? -1 : 1
      return desc ? -result : result
    }
    return 0
  })
}

/** Whole percent, or null when there are no runs yet. */
export const formatReviewRate = (rate: number | null | undefined) =>
  rate == null ? null : `${Math.round(rate)}%`

/**
 * Columns that no agent has a value for are left out of the table, so the
 * header only lists what there is to show.
 */
export const columnsWithData = (items: AgentOverviewItem[]) => ({
  description: items.some((a) => a.purpose.trim() !== ''),
  lastRun: items.some((a) => Boolean(a.lastRunAt)),
  owner: items.some((a) => Boolean(a.owner)),
  reviewRate: items.some((a) => a.reviewRate != null),
  version: items.some((a) => a.latestVersion != null),
})
