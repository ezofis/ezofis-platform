import type {
  AgentOnlyField,
  FormSchema,
  FormSchemaField,
  FormValueType,
} from '@/api/v6/agentMappingEditor'
import type { AgentMappingColumn, AgentMappingEntry } from './agentNode'

/**
 * Pure logic of the form binding and mapping editor (Agent Builder P4-5):
 * the agent's output fields, name/type matching, and the per-row checks. The
 * stored format is the node's `form.mapping` (contract 4.1) and is unchanged.
 */

export interface OutputColumn {
  label: string
  path: string
  valueType: OutputValueType
  enum?: string[]
}

export interface OutputField {
  /** "header", "Quote 1" ... the part of the path before the field. */
  group: string
  kind: 'table' | 'value'
  label: string
  /** Path in the run output, exactly as stored in the mapping. */
  path: string
  valueType: OutputValueType
  columns?: OutputColumn[]
  /** The platform (not the agent) computes it, so it is still fine to map. */
  computed?: boolean
  enum?: string[]
  /** An extra the agent produces that is not part of the form (confidence...). */
  extra?: boolean
}

export type OutputValueType = 'boolean' | 'number' | 'text'

type Schema = Record<string, unknown>
const rec = (v: unknown): Schema =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Schema) : {}

const humanise = (key: string) => {
  const text = key.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : key
}

const labelOf = (node: Schema, key: string) => {
  const label = rec(node['x-display']).label
  return typeof label === 'string' && label ? label : humanise(key)
}

const typeOf = (node: Schema): string => {
  const t = node.type
  if (Array.isArray(t)) return String(t.find((x) => x !== 'null') ?? 'string')
  return typeof t === 'string' ? t : node.properties ? 'object' : 'string'
}

const valueTypeOf = (type: string): OutputValueType =>
  type === 'number' || type === 'integer'
    ? 'number'
    : type === 'boolean'
      ? 'boolean'
      : 'text'

const enumOf = (node: Schema): string[] | undefined =>
  Array.isArray(node.enum)
    ? node.enum.filter((x): x is string => typeof x === 'string')
    : undefined

const isObjectArray = (node: Schema) =>
  typeOf(node) === 'array' && typeOf(rec(node.items)) === 'object'

const hasNestedTable = (items: Schema) =>
  Object.values(rec(items.properties)).some((p) => isObjectArray(rec(p)))

/**
 * Every field the agent can give, with its path as the mapper reads it.
 * Objects are walked (`header.company_name`); an array of objects is a table
 * (its scalar properties are the columns); a list of objects that itself holds
 * tables (several quotes, each with lines) is offered per entry
 * (`quotes[0].lines`, `quotes[1].subtotal`).
 */
export const flattenOutput = (schema: unknown): OutputField[] => {
  const out: OutputField[] = []
  const walk = (node: Schema, prefix: string, group: string) => {
    Object.entries(rec(node.properties)).forEach(([key, raw]) => {
      const child = rec(raw)
      const path = prefix ? `${prefix}.${key}` : key
      const type = typeOf(child)
      if (type === 'object') {
        walk(child, path, labelOf(child, key))
        return
      }
      if (type === 'array') {
        const items = rec(child.items)
        if (typeOf(items) === 'object') {
          if (hasNestedTable(items)) {
            const max = Math.min(
              Number(child.maxItems) > 0 ? Number(child.maxItems) : 3,
              5,
            )
            for (let i = 0; i < max; i++) {
              walk(items, `${path}[${i}]`, `${labelOf(child, key)} ${i + 1}`)
            }
            return
          }
          const columns: OutputColumn[] = Object.entries(rec(items.properties))
            .filter(([, v]) => typeOf(rec(v)) !== 'object')
            .map(([k, v]) => ({
              enum: enumOf(rec(v)),
              label: labelOf(rec(v), k),
              path: k,
              valueType: valueTypeOf(typeOf(rec(v))),
            }))
          out.push({
            columns,
            computed: Boolean(child['x-computed']),
            group,
            kind: 'table',
            label: labelOf(child, key),
            path,
            valueType: 'text',
          })
          return
        }
        // A list of plain values is written into one text control (joined).
        out.push({
          group,
          kind: 'value',
          label: labelOf(child, key),
          path,
          valueType: 'text',
        })
        return
      }
      out.push({
        computed: Boolean(child['x-computed']),
        enum: enumOf(child),
        group,
        kind: 'value',
        label: labelOf(child, key),
        path,
        valueType: valueTypeOf(type),
      })
    })
  }
  walk(rec(schema), '', '')
  return out
}

/** Outputs of the agent that exist only for the agent (not on the form), added when the schema lacks them. */
export const withAgentExtras = (
  outputs: OutputField[],
  extras: AgentOnlyField[],
): OutputField[] => {
  const have = new Set(outputs.map((o) => o.path))
  return [
    ...outputs,
    ...extras
      .filter((e) => !have.has(e.path))
      .map((e): OutputField => ({
        extra: true,
        group: 'Agent',
        kind: 'value',
        label: e.label,
        path: e.path,
        valueType: e.valueType === 'number' ? 'number' : 'text',
      })),
  ]
}

export const outputTitle = (o: Pick<OutputField, 'group' | 'label'>) =>
  o.group ? `${o.group} · ${o.label}` : o.label

/** A readable name for a stored path when the output is not (or no longer) known. */
export const prettyPath = (path: string): string =>
  path
    .replace(/\[(\d+)\]/g, (_, n) => ` ${Number(n) + 1}`)
    .split('.')
    .map(humanise)
    .join(' · ')

// ---------------------------------------------------------------------------
// Matching
// ---------------------------------------------------------------------------

const norm = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '')

const outputKeys = (o: OutputField) =>
  [norm(o.label), norm(o.path.split('.').pop() || '')].filter(Boolean)

const controlKeys = (c: { controlJsonId: string; label: string }) =>
  [norm(c.label), norm(c.controlJsonId)].filter(Boolean)

/** Can this output value go into a control of that type without surprises? */
export const fits = (
  output: Pick<OutputField, 'enum' | 'valueType'>,
  control: { valueType: FormValueType },
): boolean => {
  switch (control.valueType) {
    case 'number':
      return output.valueType === 'number'
    case 'yes_no':
      return output.valueType === 'boolean'
    case 'table':
    case 'file':
      return false
    default:
      return true
  }
}

const eligibleControls = (form: FormSchema, outputKind: 'table' | 'value') =>
  form.fields.filter(
    (f) => !f.computed && (outputKind === 'table') === (f.kind === 'table'),
  )

/** The best control for an output by name, among those not yet used. */
export const bestControlFor = (
  output: OutputField,
  form: FormSchema,
  used: ReadonlySet<string>,
): FormSchemaField | undefined => {
  const keys = outputKeys(output)
  return eligibleControls(form, output.kind).find(
    (c) =>
      !used.has(c.controlJsonId) &&
      (output.kind === 'table' || fits(output, c)) &&
      controlKeys(c).some((k) => keys.includes(k)),
  )
}

/** Columns of a table output matched to the columns of a form table by name. */
export const matchColumns = (
  output: OutputField,
  control: FormSchemaField,
  already: AgentMappingColumn[] = [],
): AgentMappingColumn[] => {
  const usedPaths = new Set(already.map((c) => c.path))
  const usedCols = new Set(already.map((c) => c.columnJsonId))
  const found: AgentMappingColumn[] = []
  ;(output.columns || []).forEach((col) => {
    if (usedPaths.has(col.path)) return
    const keys = [norm(col.label), norm(col.path)]
    const target = (control.columns || []).find(
      (c) =>
        !c.computed &&
        !usedCols.has(c.columnJsonId) &&
        fits(col, c) &&
        [norm(c.label), norm(c.columnJsonId)].some((k) => keys.includes(k)),
    )
    if (target) {
      usedCols.add(target.columnJsonId)
      found.push({ columnJsonId: target.columnJsonId, path: col.path })
    }
  })
  return found
}

/** "Map all matching names": new rows for outputs that match a free control. Existing rows are never changed. */
export const suggestEntries = (
  outputs: OutputField[],
  form: FormSchema,
  existing: AgentMappingEntry[],
): AgentMappingEntry[] => {
  const used = new Set(existing.map((m) => m.controlJsonId))
  const paths = new Set(existing.map((m) => m.path))
  const out: AgentMappingEntry[] = []
  outputs.forEach((o) => {
    if (paths.has(o.path) || o.extra) return
    const control = bestControlFor(o, form, used)
    if (!control) return
    if (o.kind === 'table') {
      const columns = matchColumns(o, control)
      if (columns.length === 0) return
      used.add(control.controlJsonId)
      out.push({
        columns,
        controlJsonId: control.controlJsonId,
        kind: 'table',
        path: o.path,
      })
      return
    }
    used.add(control.controlJsonId)
    out.push({
      controlJsonId: control.controlJsonId,
      kind: 'field',
      path: o.path,
    })
  })
  return out
}

// ---------------------------------------------------------------------------
// Row checks (plain words; the server's mapping/validate says the same)
// ---------------------------------------------------------------------------

export interface RowIssue {
  message: string
  severity: 'error' | 'warning'
  /** Index of the column row the message is about (tables), else the row. */
  column?: number
}

export const checkEntry = (
  entry: AgentMappingEntry,
  index: number,
  all: AgentMappingEntry[],
  outputs: OutputField[],
  form: FormSchema,
  skipCalculated: boolean,
): RowIssue[] => {
  const issues: RowIssue[] = []
  const output = outputs.find((o) => o.path === entry.path)
  const control = form.fields.find(
    (f) => f.controlJsonId === entry.controlJsonId,
  )

  if (!entry.path) {
    issues.push({ message: 'Choose what the agent gives.', severity: 'error' })
  } else if (outputs.length > 0 && !output) {
    issues.push({
      message: 'The agent does not give this any more.',
      severity: 'error',
    })
  }
  if (!entry.controlJsonId) {
    issues.push({
      message: 'Choose the form field to fill.',
      severity: 'error',
    })
    return issues
  }
  if (!control) {
    issues.push({
      message: 'This field is no longer on the form.',
      severity: 'error',
    })
    return issues
  }
  if (control.computed) {
    issues.push({
      message: skipCalculated
        ? 'The form calculates this field, so the agent will not write it.'
        : 'The form calculates this field. Writing it may be overwritten.',
      severity: 'warning',
    })
  }
  if (all.findIndex((m) => m.controlJsonId === entry.controlJsonId) < index) {
    issues.push({
      message: 'Another row already fills this field. The later row wins.',
      severity: 'warning',
    })
  }
  const isTableControl = control.kind === 'table'
  if (output) {
    if ((output.kind === 'table') !== isTableControl) {
      issues.push({
        message: isTableControl
          ? 'This is a table on the form, but the agent gives a single value.'
          : 'The agent gives a table, but this form field is not a table.',
        severity: 'error',
      })
    } else if (!isTableControl && !fits(output, control)) {
      issues.push({
        message:
          control.valueType === 'number'
            ? 'This field expects a number, but the agent gives text.'
            : 'This field expects yes or no, but the agent gives another kind of value.',
        severity: 'warning',
      })
    }
    if (
      !isTableControl &&
      control.valueType === 'choice' &&
      output.enum &&
      control.options &&
      control.options.length > 0
    ) {
      const missing = output.enum.filter(
        (v) =>
          !control.options!.some(
            (o) => o.trim().toLowerCase() === v.toLowerCase(),
          ),
      )
      if (missing.length > 0) {
        issues.push({
          message: `The form does not offer: ${missing.slice(0, 4).join(', ')}. Those values would not be written.`,
          severity: 'warning',
        })
      }
    }
  }
  if (isTableControl) {
    ;(entry.columns || []).forEach((col, ci) => {
      const target = (control.columns || []).find(
        (c) => c.columnJsonId === col.columnJsonId,
      )
      if (!target) {
        issues.push({
          column: ci,
          message: 'This column is no longer in the form table.',
          severity: 'error',
        })
        return
      }
      const src = output?.columns?.find((c) => c.path === col.path)
      if (output && !src) {
        issues.push({
          column: ci,
          message: 'The agent does not give this column any more.',
          severity: 'error',
        })
      } else if (src && !fits(src, target)) {
        issues.push({
          column: ci,
          message: 'This column expects a number, but the agent gives text.',
          severity: 'warning',
        })
      }
    })
    if ((entry.columns || []).length === 0) {
      issues.push({
        message: 'No columns are matched yet. Rows are matched by column name.',
        severity: 'warning',
      })
    }
  }
  return issues
}

/** Required form fields nothing fills (a person has to). Number-series and derived controls count as filled. */
export const unmappedRequired = (
  form: FormSchema,
  mapping: AgentMappingEntry[],
  filledByOther: string[] = [],
): FormSchemaField[] => {
  const filled = new Set([
    ...mapping.map((m) => m.controlJsonId),
    ...filledByOther,
  ])
  return form.fields.filter(
    (f) => f.required && !f.computed && !filled.has(f.controlJsonId),
  )
}

/** Form fields that were mapped but have gone from the form (drift). */
export const missingControls = (
  form: FormSchema,
  mapping: AgentMappingEntry[],
): string[] =>
  mapping
    .map((m) => m.controlJsonId)
    .filter((id) => id && !form.fields.some((f) => f.controlJsonId === id))

export const emptyEntry = (
  kind: 'field' | 'table' = 'field',
): AgentMappingEntry => ({
  controlJsonId: '',
  kind,
  path: '',
})
