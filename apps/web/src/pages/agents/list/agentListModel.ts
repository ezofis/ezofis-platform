import type {
  AgentLifecycleStatus,
  AgentOverviewItem,
} from '@/api/v6/agentLifecycle'

export type AgentListFilter =
  'all' | 'archived' | 'attention' | 'draft' | 'live'

export const FILTERS: AgentListFilter[] = [
  'all',
  'live',
  'draft',
  'attention',
  'archived',
]

/**
 * Display filter only. Which agents "need attention" is decided by the server
 * (`needsAttention`); the browser never recomputes it.
 */
export const filterAgents = (
  items: AgentOverviewItem[],
  filter: AgentListFilter,
  query: string,
): AgentOverviewItem[] => {
  const q = query.trim().toLowerCase()
  return items.filter((a) => {
    const inFilter =
      filter === 'all'
        ? a.status !== 'archived'
        : filter === 'attention'
          ? a.needsAttention && a.status !== 'archived'
          : filter === 'live'
            ? a.status === 'live' || a.status === 'live_changes_waiting'
            : a.status === filter
    return inFilter && `${a.name} ${a.purpose}`.toLowerCase().includes(q)
  })
}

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

/** Whole percent, or null when there are no runs yet. */
export const formatReviewRate = (rate: number | null | undefined) =>
  rate == null ? null : `${Math.round(rate)}%`
