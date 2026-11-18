import type {
  Check,
  CheckBuilder,
  CheckCondition,
  CheckField,
  CheckMeasure,
  CheckTemplate,
  CheckView,
} from '@/api/v6/agentChecks'

/** Pure helpers of the Checks editor: field picker options and builder defaults. */

export interface RefOption {
  id: string
  name: string
  /** Schema path of the field (for a list: `orders[].lines[]`). */
  path: string
}

const isOutputLevel = (f: CheckField) => f.in_array === null

const stripArr = (path: string) => path.replace(/\[\]/g, '')

/** Parent list path of `a[].b[]` is `a[]`; of `a[]` is null. */
export const parentScope = (scope: string | null | undefined) => {
  if (!scope) return null
  const i = scope.lastIndexOf('[].')
  return i > 0 ? scope.slice(0, i + 2) : null
}

/** Lists a check can look at: every list field of the answer. */
export const scopeOptions = (fields: CheckField[]): RefOption[] =>
  fields
    .filter((f) => f.array)
    .map((f) => ({ id: f.path, name: stripArr(f.path), path: f.path }))

/**
 * Fields a reference can point to: fields of the answer itself (`output.x`),
 * and fields of the current row of the scope (`item.x`, `parent.x`).
 * `arrays` true lists the list fields instead of plain ones.
 */
export const refOptions = (
  fields: CheckField[],
  scope: string | null | undefined,
  arrays = false,
): RefOption[] => {
  const out: RefOption[] = []
  const want = (f: CheckField) => (arrays ? f.array : !f.array)
  for (const f of fields) {
    if (!want(f)) continue
    if (isOutputLevel(f)) {
      out.push({
        id: `output.${stripArr(f.path)}`,
        name: stripArr(f.path),
        path: f.path,
      })
    } else if (scope && f.in_array === scope) {
      out.push({
        id: `item.${f.relative}`,
        name: `row: ${f.relative}`,
        path: f.path,
      })
    } else if (scope && f.in_array === parentScope(scope)) {
      out.push({
        id: `parent.${f.relative}`,
        name: `parent row: ${f.relative}`,
        path: f.path,
      })
    }
  }
  return out
}

/** Fields inside one list (`each.x` in a filter, or the field of a sum). */
export const innerFields = (
  fields: CheckField[],
  arrayPath: string | undefined,
) => fields.filter((f) => f.in_array === arrayPath && !f.array)

/** Schema path of the list a reference such as `item.lines` points to. */
export const arrayPathOf = (
  fields: CheckField[],
  scope: string | null | undefined,
  ref: string | undefined,
): string | undefined =>
  ref
    ? refOptions(fields, scope, true).find((o) => o.id === ref)?.path
    : undefined

export const emptyCondition = (): CheckCondition => ({
  field: '',
  op: 'eq',
  value: '',
})

export const emptyMeasure = (
  kind: CheckMeasure['kind'] = 'count',
): CheckMeasure =>
  kind === 'number'
    ? { kind, value: 0 }
    : kind === 'field'
      ? { field: '', kind }
      : { array: '', kind, where: [] }

export const newBuilder = (template: CheckTemplate): CheckBuilder => {
  const params: Record<string, unknown> = {}
  for (const p of template.params) {
    if (p.type === 'measure')
      params[p.name] = emptyMeasure(
        (p.kinds?.[0] as CheckMeasure['kind']) || 'count',
      )
    else if (p.type === 'list') params[p.name] = []
    else if (p.default !== undefined) params[p.name] = p.default
  }
  return {
    params,
    scope: null,
    template: template.id,
    v: 1,
    when: template.needs_when ? [emptyCondition()] : [],
  }
}

export const newBuilderCheck = (template: CheckTemplate): Check => ({
  builder: newBuilder(template),
  id: '',
  name: '',
  severity: 'error',
})

export const newAdvancedCheck = (): Check => ({
  expect: '',
  id: '',
  name: '',
  severity: 'error',
})

/** `1, 2, abc` to a list of numbers and texts. */
export const parseList = (text: string): Array<number | string> =>
  text
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (/^-?\d+(\.\d+)?$/.test(s) ? Number(s) : s))

export const listText = (value: unknown): string =>
  Array.isArray(value) ? value.join(', ') : ''

export const parseScalar = (text: string): number | string =>
  /^-?\d+(\.\d+)?$/.test(text.trim()) ? Number(text.trim()) : text

export const isAdvanced = (c: Check) => !c.builder

export const checkLabel = (c: Check) => c.name || c.id || ''

/** Local problems that block Save before the server is asked. */
export const checkProblems = (checks: CheckView[]): string[] => {
  const out: string[] = []
  const seen = new Set<string>()
  checks.forEach((c, i) => {
    const label = checkLabel(c) || `#${i + 1}`
    if (!c.name?.trim() && !c.id) out.push(`Check ${i + 1}: give it a name.`)
    if (!c.builder && !c.expect?.trim())
      out.push(`${label}: write the check or build it with a template.`)
    const key = (c.id || c.name || '').toLowerCase()
    if (key && seen.has(key))
      out.push(`${label}: the name is already used by another check.`)
    seen.add(key)
  })
  return out
}

export const checksDirty = (a: CheckView[], b: CheckView[]) =>
  JSON.stringify(a.map(({ plain: _p, ...r }) => r)) !==
  JSON.stringify(b.map(({ plain: _p, ...r }) => r))

export const pick = <T extends { id: string }>(
  options: T[],
  id: string | undefined,
) => options.find((o) => o.id === id) ?? null
