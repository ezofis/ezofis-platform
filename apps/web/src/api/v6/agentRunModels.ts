export type ModelSkipped = { calls: number; error: string; model: string }

export type ModelUsed = { calls: number; fallback: boolean; model: string }

const list = <T>(value: unknown): T[] =>
  Array.isArray(value) ? (value as T[]) : []

/** Which models really answered a run, from its `model_params` (administrators only). Empty for runs of an older agents service. */
export function readModelUse(params: unknown) {
  const p = (params ?? {}) as Record<string, unknown>
  const used = list<ModelUsed>(p.models_used)
  return {
    fellBack: used.some((m) => m.fallback),
    skipped: list<ModelSkipped>(p.models_skipped),
    used,
  }
}
