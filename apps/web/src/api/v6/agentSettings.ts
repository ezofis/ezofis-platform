import { axiosV6 } from '../axios'

/**
 * Account settings of the Agent Builder (contracts/agent-builder/settings-api.md,
 * section 3): the evaluation gate and the default pass rules (correct
 * decisions, important cases, test cases for a first version). The server
 * decides who may change them (`can_change`), checks every value and removes
 * admin-only parts for others; this file only calls the routes and reshapes
 * the snake_case answers.
 */

const BASE = '/agent-builder'

export interface AgentBuilderSettings {
  canChange: boolean
  gate: {
    /** Agents that are not archived and save straight to live; 0 = no banner. */
    agentsWithoutGate: number
    enabled: boolean
    /** False only when an admin switched the gate off on purpose. */
    newAgents: boolean
    source: SettingSource
  }
  /** Newest first; only sent to people who can change the settings. */
  recentChanges: SettingsChange[]
  thresholds: {
    correctDecisions: SettingValue
    importantCases: SettingValue
    minCases: SettingValue
  }
  updatedAt: null | string
  updatedBy: null | string
}

/** Send only the fields that change; `null` puts a field back to the default. */
export interface AgentBuilderSettingsPatch {
  correct_decisions?: null | number
  gate_enabled?: boolean | null
  important_cases?: null | number
  min_cases?: null | number
}

export interface SettingsChange {
  actor: string
  at: string
  changes: { field: string; from: unknown; to: unknown }[]
}

export type SettingSource = 'default' | 'tenant'

export interface SettingValue {
  source: SettingSource
  value: number
}

export class SettingsError extends Error {
  constructor(
    public code: 'forbidden' | 'invalid' | 'unknown',
    public status: number,
    public issues: { message: string; path: string }[] = [],
  ) {
    super(code)
    this.name = 'SettingsError'
  }
}

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
const str = (v: unknown) => (typeof v === 'string' ? v : '')
const num = (v: unknown, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? v : fallback
const source = (v: unknown): SettingSource =>
  v === 'tenant' ? 'tenant' : 'default'

const setting = (v: unknown, fallback: number): SettingValue => {
  const r = rec(v)
  return { source: source(r.source), value: num(r.value, fallback) }
}

export const normalizeSettings = (raw: unknown): AgentBuilderSettings => {
  const r = rec(raw)
  const gate = rec(r.gate)
  const th = rec(r.thresholds)
  return {
    canChange: r.can_change === true,
    gate: {
      agentsWithoutGate: num(gate.agents_without_gate, 0),
      enabled: gate.enabled === true,
      newAgents: gate.new_agents !== false,
      source: source(gate.source),
    },
    recentChanges: (Array.isArray(r.recent_changes)
      ? r.recent_changes
      : []
    ).map((c) => {
      const x = rec(c)
      return {
        actor: str(x.actor),
        at: str(x.at),
        changes: Object.entries(rec(x.changes)).map(([field, v]) => ({
          field,
          from: rec(v).from ?? null,
          to: rec(v).to ?? null,
        })),
      }
    }),
    thresholds: {
      correctDecisions: setting(th.correct_decisions, 0.9),
      importantCases: setting(th.important_cases, 1),
      minCases: setting(th.min_cases, 5),
    },
    updatedAt: str(r.updated_at) || null,
    updatedBy: str(r.updated_by) || null,
  }
}

export const toSettingsError = (e: unknown): SettingsError => {
  if (e instanceof SettingsError) return e
  const response = rec(rec(e).response)
  const status = Number(response.status) || 0
  const data = rec(response.data)
  const issues = (Array.isArray(data.issues) ? data.issues : []).map((i) => ({
    message: str(rec(i).message),
    path: str(rec(i).path),
  }))
  const code =
    data.error === 'invalid' || status === 422
      ? 'invalid'
      : data.error === 'forbidden' || status === 403
        ? 'forbidden'
        : 'unknown'
  return new SettingsError(code, status, issues)
}

export const agentSettingsApi = {
  get: async () => {
    try {
      const { data } = await axiosV6.get(`${BASE}/settings`)
      return normalizeSettings(data)
    } catch (e) {
      throw toSettingsError(e)
    }
  },
  update: async (patch: AgentBuilderSettingsPatch) => {
    try {
      const { data } = await axiosV6.put(`${BASE}/settings`, patch)
      return normalizeSettings(data)
    } catch (e) {
      throw toSettingsError(e)
    }
  },
}

export const agentSettingsKey = ['agent-builder', 'settings'] as const
