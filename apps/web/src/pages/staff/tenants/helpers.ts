import type {
  AgentModelBody,
  BundleInstallResult,
  CatalogModelOption,
  InferencePoint,
  PolicyField,
  SampleRow,
} from '@/api/v6/staff'

export const NONE = '__none__'
export const GLOBAL = '__global__'

export const sourceLabel = (source: InferencePoint['source']) =>
  ({
    agent: 'Set for this point',
    system: 'System default',
    tenant: 'Customer default',
  })[source]

/** "Primary → fallback 1 → fallback 2", as the labels staff recognise. */
export const routeLabels = (
  point: Pick<InferencePoint, 'fallbacks' | 'model'>,
) => [point.model.label, ...point.fallbacks.map((f) => f.label)]

export type PolicyEdits = Record<string, string>

/** A policy edit is one of: GLOBAL (remove the customer's own setting), a value, or on/off for switches. */
export const policyEditValue = (field: PolicyField): string => {
  if (field.tenant_value === null || field.tenant_value === undefined)
    return GLOBAL
  if (typeof field.tenant_value === 'boolean')
    return field.tenant_value ? 'on' : 'off'
  return field.tenant_value
}

export const buildPolicyPatch = (
  fields: PolicyField[],
  edits: PolicyEdits,
): Record<string, boolean | null | string> => {
  const patch: Record<string, boolean | null | string> = {}
  for (const field of fields) {
    const edited = edits[field.name]
    if (edited === undefined || edited === policyEditValue(field)) continue
    if (edited === GLOBAL) patch[field.name] = null
    else if (field.type === 'bool') patch[field.name] = edited === 'on'
    else patch[field.name] = edited
  }
  return patch
}

export const describeGlobal = (field: PolicyField) =>
  typeof field.global_value === 'boolean'
    ? field.global_value
      ? 'on'
      : 'off'
    : String(field.global_value)

const findModel = (row: SampleRow, models: CatalogModelOption[]) =>
  models.find(
    (m) =>
      (row.slug && m.slug === row.slug) ||
      m.model.toLowerCase() === row.model.toLowerCase(),
  )

/**
 * What "Use Burgr's pick" would save: the first callable catalog model as the model, the next two distinct ones as
 * fallbacks. Our own boxes are never saved here (they are not catalog models; the customer's "Our own models" policy
 * decides when Burgr may use them), so they are skipped and reported.
 */
export const defaultsFromRanking = (
  ranking: SampleRow[],
  models: CatalogModelOption[],
): { body: AgentModelBody; skippedOwn: number } | null => {
  const picked: CatalogModelOption[] = []
  let skippedOwn = 0
  for (const row of ranking) {
    if (row.own_model) {
      skippedOwn += 1
      continue
    }
    const model = findModel(row, models)
    if (model && !picked.some((p) => p.id === model.id)) picked.push(model)
  }
  if (picked.length === 0) return null
  return {
    body: {
      fallback2_model_id: picked[2]?.id ?? null,
      fallback_model_id: picked[1]?.id ?? null,
      model_id: picked[0].id,
    },
    skippedOwn,
  }
}

export const modelIdBySlug = (
  models: CatalogModelOption[],
  slug?: null | string,
) => models.find((m) => m.slug === slug)?.id ?? NONE

export const costLabel = (cost?: null | number) => {
  if (cost === undefined || cost === null) return '-'
  if (cost === 0) return 'free'
  return cost < 0.01 ? `$${cost.toPrecision(2)}` : `$${cost.toFixed(3)}`
}

/** One line per resource of an FTL import, then whether the agent was published, then the issues. Plain text, no file content. */
export const importSummaryLines = (result: {
  issues: string[]
  published: boolean
  resources: Record<
    string,
    {
      error?: null | string
      ok: boolean
      revision?: null | number
      rows_kept?: null | number
      warnings?: number
    }
  >
}) => [
  ...Object.entries(result.resources).map(([name, r]) =>
    r.ok
      ? `${name}: ok, revision ${r.revision ?? '?'}, ${r.rows_kept ?? '?'} rows${r.warnings ? `, ${r.warnings} warnings` : ''}`
      : `${name}: failed. ${r.error ?? ''}`.trim(),
  ),
  ...result.issues.map((issue) => `Issue: ${issue}`),
]

/** The three FTL files the import takes, by form field. */
export const FTL_FIELDS = ['rulebook', 'overrides', 'price_book'] as const

const PART_ACTIONS: Record<string, string> = {
  created: 'created',
  draft_saved: 'saved as a draft, not published',
  kept: 'kept as the customer has it',
  none: 'already up to date',
  published: 'installed and published',
  updated: 'updated',
  would_create: 'would be created',
  would_update: 'would be updated',
}

/** One line per part of a bundle install (agent, each table or rule book, each number series), plain text: what was done, or what would be. */
export const bundleInstallLines = (r: BundleInstallResult): string[] => {
  const act = (a: string) => PART_ACTIONS[a] ?? a
  const lines = [
    `Agent ${r.agent.slug}: ${act(r.agent.action)}${r.agent.published_version ? `, published version ${r.agent.published_version}` : ''}`,
  ]
  for (const p of r.resources) {
    const rows = p.rows_active ?? p.rows_in_bundle
    lines.push(
      p.ok === false
        ? `${p.name}: failed. ${p.error ?? ''}`.trim()
        : `${p.name}: ${act(p.action)}${rows === undefined || rows === null ? '' : `, ${rows} rows`}`,
    )
  }
  for (const s of r.number_series) {
    if (s.state === 'exists')
      lines.push(
        `Number series ${s.name}: ${s.action === 'created' ? `created, starts at ${s.start_at}` : `already there (${s.actual_format ?? s.format}, last number ${s.last_number ?? 'none yet'}), not changed`}`,
      )
    else if (s.state === 'missing')
      lines.push(
        `Number series ${s.name}: would be created (${s.format}), starts at ${s.start_at}${s.highest_found === null || s.highest_found === undefined ? '' : ` after ${s.highest_found}`}`,
      )
    else lines.push(`Number series ${s.name}: ${s.state}`)
    if (s.note) lines.push(`  ${s.note}`)
  }
  return lines
}
