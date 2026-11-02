import type {
  GatewayDecision,
  GatewayField,
  GatewaySettingsUpdate,
} from '@/api/v6/staff'

export type FieldEdits = Record<string, boolean | number | string>

/** Only what staff actually changed, so a save never rewrites untouched settings. */
export const buildSettingsPatch = (
  fields: GatewayField[],
  edits: FieldEdits,
  routing: { goal: string; prompt_check: boolean },
  edited: { goal?: string; prompt_check?: boolean },
): GatewaySettingsUpdate => {
  const settings: Record<string, boolean | number | string> = {}
  for (const field of fields) {
    if (!(field.name in edits)) continue
    if (edits[field.name] !== field.value)
      settings[field.name] = edits[field.name]
  }
  const out: GatewaySettingsUpdate = {}
  if (Object.keys(settings).length > 0) out.settings = settings
  const route: { goal?: string; prompt_check?: boolean } = {}
  if (edited.goal !== undefined && edited.goal !== routing.goal)
    route.goal = edited.goal
  if (
    edited.prompt_check !== undefined &&
    edited.prompt_check !== routing.prompt_check
  )
    route.prompt_check = edited.prompt_check
  if (Object.keys(route).length > 0) out.routing = route
  return out
}

export const hasChanges = (patch: GatewaySettingsUpdate) =>
  Boolean(patch.settings || patch.routing)

export const groupFields = (fields: GatewayField[]) => {
  const groups: { fields: GatewayField[]; name: string }[] = []
  for (const field of fields) {
    let group = groups.find((g) => g.name === field.group)
    if (!group) {
      group = { fields: [], name: field.group }
      groups.push(group)
    }
    group.fields.push(field)
  }
  return groups
}

export type DecisionResult = 'failed' | 'fell back' | 'ok' | 'retried'

export const decisionResult = (d: GatewayDecision): DecisionResult => {
  if (!d.ok) return 'failed'
  if (d.fell_back) return 'fell back'
  if (d.retries > 0) return 'retried'
  return 'ok'
}

export const formatMs = (ms?: number) => {
  if (ms === undefined || Number.isNaN(ms)) return '-'
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`
}

export const percent = (part?: number, total?: number) => {
  if (!total || part === undefined) return '0%'
  return `${Math.round((part / total) * 100)}%`
}
