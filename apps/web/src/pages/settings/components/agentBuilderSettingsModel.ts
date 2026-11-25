import type {
  AgentBuilderSettingsPatch,
  AgentBuilderSettings as Settings,
} from '@/api/v6/agentSettings'

/** What the Agent Builder settings form edits: rates as percentages (90 = 90%). */
export interface AgentSettingsForm {
  correctDecisions: number | string
  gateEnabled: boolean
  importantCases: number | string
  minCases: number | string
}

/** 0.9 → 90 (one decimal at most), for the percent fields. */
const toPercent = (rate: number) => Math.round(rate * 1000) / 10

export const fromSettings = (s: Settings): AgentSettingsForm => ({
  correctDecisions: toPercent(s.thresholds.correctDecisions.value),
  gateEnabled: s.gate.enabled,
  importantCases: toPercent(s.thresholds.importantCases.value),
  minCases: s.thresholds.minCases.value,
})

const asNumber = (v: number | string) =>
  typeof v === 'number' ? v : v.trim() === '' ? NaN : Number(v)

/**
 * Only the fields that changed, in the API's words. The server checks every
 * value (range, whole number) and answers 422 with plain issues.
 */
export const settingsPatch = (
  saved: Settings,
  form: AgentSettingsForm,
): AgentBuilderSettingsPatch => {
  const patch: AgentBuilderSettingsPatch = {}
  if (form.gateEnabled !== saved.gate.enabled)
    patch.gate_enabled = form.gateEnabled
  const correct = asNumber(form.correctDecisions)
  if (correct !== toPercent(saved.thresholds.correctDecisions.value))
    patch.correct_decisions = Number.isNaN(correct) ? null : correct / 100
  const important = asNumber(form.importantCases)
  if (important !== toPercent(saved.thresholds.importantCases.value))
    patch.important_cases = Number.isNaN(important) ? null : important / 100
  const min = asNumber(form.minCases)
  if (min !== saved.thresholds.minCases.value)
    patch.min_cases = Number.isNaN(min) ? null : min
  return patch
}
