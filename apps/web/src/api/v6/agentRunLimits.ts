/**
 * The limits and model settings a run actually used, as one line for the technical details (administrators only), so two runs of the
 * same agent can be compared. `params` is the run's `model_params`: the Try it answer and the workflow run envelope both carry it.
 */
export function describeRunLimits(params: unknown): string {
  if (!params || typeof params !== 'object') return ''
  const p = params as Record<string, unknown>
  const parts: string[] = []
  const add = (label: string, v: unknown, unit = '') => {
    if (v === null || v === undefined || v === '') return
    parts.push(`${label} ${typeof v === 'number' ? v.toLocaleString('en-US') : String(v)}${unit}`)
  }
  add('reading limit', p.token_budget)
  add('tool rounds', p.max_tool_rounds)
  add('timeout', p.timeout_s, ' s')
  add('reasoning', p.reasoning_effort)
  add('temperature', p.temperature)
  return parts.join(' · ')
}
