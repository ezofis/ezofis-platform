import type {
  AgentReleaseRun,
  AgentReleaseTenant,
  AgentReleaseTenantResult,
  AgentReleaseTenantStatus,
} from '@/api/v6/agentReleases'

export type ReleaseTone = 'danger' | 'neutral' | 'success' | 'warning'

/** What happened (or would happen) for one client, and how to colour it. Actions come from the agents service. */
export const resultTone = (r: AgentReleaseTenantResult): ReleaseTone => {
  if (r.error) return 'danger'
  const action = r.result?.action ?? ''
  if (
    [
      'created',
      'updated',
      'would_create',
      'would_update',
      'would_publish',
    ].includes(action)
  )
    return 'success'
  if (['kept', 'draft_saved', 'would_save_draft'].includes(action))
    return 'warning'
  return 'neutral'
}

/** The clients that failed in a run, as the `onlyTenantIds` text to re-run just them. Empty when none failed. */
export const failedTenantIds = (
  run: AgentReleaseRun | null | undefined,
): string =>
  (run?.results ?? [])
    .filter((r) => r.error)
    .map((r) => r.tenantId)
    .join(',')

/** One row per client and released agent, for the status table. A client the service could not read gives one row with its error. */
export interface StatusRow {
  error: null | string
  matches: boolean
  name: string
  publishedVersion: null | number
  releasedVersion: null | number
  slug: string
  sourceSlug: string
  tenantId: string
  tenantName: string
}

export const statusRows = (tenants: AgentReleaseTenantStatus[]): StatusRow[] =>
  tenants.flatMap((t): StatusRow[] => {
    const tenantName = t.tenantName || t.tenantId
    if (t.error || !t.agents) {
      return [
        {
          error: t.error ?? null,
          matches: false,
          name: '',
          publishedVersion: null,
          releasedVersion: null,
          slug: '',
          sourceSlug: '',
          tenantId: t.tenantId,
          tenantName,
        },
      ]
    }
    return t.agents.map((a) => ({
      error: null,
      matches: a.matches_release,
      name: a.name,
      publishedVersion: a.published_version,
      releasedVersion: a.release?.source_version ?? null,
      slug: a.slug,
      sourceSlug: a.release?.source_slug ?? '',
      tenantId: t.tenantId,
      tenantName,
    }))
  })

/** The version a one-client roll-back goes back to: one before what the client runs now; null when there is nothing earlier. */
export const previousVersion = (row: StatusRow): null | number =>
  row.releasedVersion && row.releasedVersion > 1
    ? row.releasedVersion - 1
    : null

/** The `error` code of an API answer (`{"error": "release_source_not_set", "detail": ...}`), or null. */
export const releaseErrorCode = (data: unknown): null | string =>
  data &&
  typeof data === 'object' &&
  typeof (data as { error?: unknown }).error === 'string'
    ? (data as { error: string }).error
    : null

/** The clients a release can go to, as dropdown options by name (the source and tenants without Agent Builder are left out). */
export const clientOptions = (tenants: AgentReleaseTenant[]) =>
  tenants
    .filter((t) => t.canReceive)
    .map((t) => ({ id: t.id, name: t.name || t.id, value: t.id }))

/** The comma separated ids the API takes, from the chosen options (and back). */
export const idsText = (chosen: { id: number | string }[]): string =>
  chosen.map((o) => String(o.id)).join(',')

export const idsOf = (text: string): string[] =>
  text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
