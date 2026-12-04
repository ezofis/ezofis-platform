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

/** How a tenant reads in a dropdown: "Name · owner@example.com · Live" (Sandbox for a sandbox). */
export const tenantLabel = (
  t: AgentReleaseTenant,
  words: { live: string; sandbox: string },
): string =>
  [
    t.name || t.id,
    t.email,
    t.environment === 'sandbox' ? words.sandbox : words.live,
  ]
    .filter(Boolean)
    .join(' · ')

/** Every tenant as a dropdown option, labelled with name, email and type. */
export const tenantOptions = (
  tenants: AgentReleaseTenant[],
  words: { live: string; sandbox: string },
) =>
  tenants.map((t) => ({ id: t.id, name: tenantLabel(t, words), value: t.id }))

/** The clients a release can go to (the source and tenants without Agent Builder are left out). */
export const clientOptions = (
  tenants: AgentReleaseTenant[],
  words: { live: string; sandbox: string },
) =>
  tenantOptions(
    tenants.filter((t) => t.canReceive),
    words,
  )

/** What clients read about AP Invoice when the release record has no description yet. */
export const DEFAULT_AP_INVOICE_DESCRIPTION =
  'Reads incoming supplier invoices, matches each one to its purchase order, checks for duplicates and fills the AP screens (Decision Details, AP Dashboard, Matched Status).'

/** The description to start the form with: the one already released for this agent, else the AP Invoice default for ap-invoice. */
export const startingDescription = (
  releases: { description?: string; target_slug: string }[],
  targetSlug: string,
): string =>
  releases.find((r) => r.target_slug === targetSlug)?.description ||
  (targetSlug === 'ap-invoice' ? DEFAULT_AP_INVOICE_DESCRIPTION : '')

/** The comma separated ids the API takes, from the chosen options (and back). */
export const idsText = (chosen: { id: number | string }[]): string =>
  chosen.map((o) => String(o.id)).join(',')

export const idsOf = (text: string): string[] =>
  text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
