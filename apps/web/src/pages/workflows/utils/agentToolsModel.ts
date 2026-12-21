import type {
  FormulaInput,
  FormulaOutput,
  FormulaRule,
  FormulaStep,
  FormulaTool,
  StepKind,
  ValueType,
} from '@/api/v6/agentTools'

/** Pure helpers of the Tools editor: defaults, local checks, names a formula can use, sample inputs. */

export const TOOL_NAME_RE = /^[a-z][a-z0-9_]{1,39}$/
export const IDENT_RE = /^[a-z][a-z0-9_]{0,30}$/
const RESERVED = new Set([
  'as',
  'break',
  'const',
  'continue',
  'count',
  'else',
  'false',
  'for',
  'function',
  'has_row',
  'if',
  'import',
  'in',
  'inputs',
  'let',
  'lookup',
  'loop',
  'money',
  'namespace',
  'null',
  'output',
  'package',
  'return',
  'round2',
  'round2_div',
  'sum_by',
  'true',
  'var',
  'void',
  'while',
])
const BUILTIN = new Set([
  'add_record',
  'calculate',
  'derive_variant',
  'ez_decide',
  'find_record',
  'get_rule',
  'load_rule',
  'load_skill',
  'lookup',
  'lookup_many',
  'read_document',
  'search_memory',
  'search_records',
  'search_rules',
  'search_table',
  'search_tickets',
  'submit_output',
])
// Mirrors the server's sandbox pre-scan: a call or namespace that reaches outside the formula language.
const FORBIDDEN = new Set([
  'eval',
  'exec',
  'fetch',
  'http',
  'https',
  'import',
  'open',
  'os',
  'read',
  'request',
  'socket',
  'subprocess',
  'sys',
  'system',
  'write',
])

export const LIMITS = { inputs: 12, result: 12, rules: 50, steps: 12 }

/** Plain words for the value types. */
export const TYPE_LABELS: Record<ValueType, string> = {
  boolean: 'Yes / no',
  integer: 'Whole number',
  number: 'Number',
  string: 'Text',
}

export const emptyTool = (): FormulaTool => ({
  description: '',
  enabled: true,
  inputs: [],
  name: '',
  result: [{ expr: '', name: 'result', type: 'string' }],
  steps: [],
})

/** Lowercase, underscores: "Budget check" -> "budget_check". */
export const toolSlug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^[^a-z]+/, '')
    .slice(0, 40)

const used = (tool: FormulaTool) => [
  ...tool.inputs.map((i) => i.name),
  ...tool.steps.map((s) => s.id),
]

const nextName = (base: string, taken: string[]): string => {
  let n = 1
  while (taken.includes(`${base}${n}`)) n += 1
  return `${base}${n}`
}

export const newInput = (tool: FormulaTool): FormulaInput => ({
  name: nextName('input', used(tool)),
  required: true,
  type: 'string',
})

export const newStep = (tool: FormulaTool, kind: StepKind): FormulaStep => {
  const id = nextName(
    kind === 'calc' ? 'value' : kind === 'lookup' ? 'row' : 'rules',
    used(tool),
  )
  if (kind === 'calc') return { expr: '', id, kind }
  if (kind === 'lookup') return { id, key: '', kind, table: '' }
  return {
    id,
    kind,
    mode: 'first',
    rules: [{ id: 'R1', then: { value: '' }, when: '' }],
  }
}

export const newRule = (step: FormulaStep): FormulaRule => {
  const ids = (step.rules ?? []).map((r) => r.id)
  let n = ids.length + 1
  while (ids.includes(`R${n}`)) n += 1
  return { id: `R${n}`, then: { value: '' }, when: '' }
}

export const newOutput = (tool: FormulaTool): FormulaOutput => ({
  expr: '',
  name: nextName('result', tool.result.map((r) => r.name).concat(used(tool))),
  type: 'string',
})

/**
 * Names an expression at step `index` may use (inputs and the steps before it), with a
 * short hint of how to read each; for the "insert a name" chips. `index` past the last
 * step gives everything (the result expressions).
 */
export const namesAt = (
  tool: FormulaTool,
  index: number,
): Array<{ hint: string; insert: string; name: string }> => [
  ...tool.inputs
    .filter((i) => i.name)
    .map((i) => ({ hint: TYPE_LABELS[i.type], insert: i.name, name: i.name })),
  ...tool.steps.slice(0, Math.max(0, index)).flatMap((s) => {
    if (!s.id) return []
    if (s.kind === 'lookup')
      return [
        {
          hint: 'found: yes / no',
          insert: `${s.id}.found`,
          name: `${s.id}.found`,
        },
        {
          hint: 'a column of the row',
          insert: `${s.id}.row.`,
          name: `${s.id}.row.…`,
        },
      ]
    if (s.kind === 'rules')
      return [
        {
          hint: 'a rule matched',
          insert: `${s.id}.matched`,
          name: `${s.id}.matched`,
        },
        {
          hint: 'a value of the matched rule',
          insert: `${s.id}.values.`,
          name: `${s.id}.values.…`,
        },
      ]
    return [{ hint: 'a worked-out value', insert: s.id, name: s.id }]
  }),
]

const words = (expr: string): string[] => {
  const code = expr.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""')
  const out: string[] = []
  const re = /[A-Za-z_]\w*/g
  let m: null | RegExpExecArray
  while ((m = re.exec(code))) {
    const before = code.slice(0, m.index).trimEnd()
    const after = code.slice(m.index + m[0].length).trimStart()
    if (before.endsWith('.')) continue
    if (
      (m[0].startsWith('__') && m[0].endsWith('__')) ||
      (FORBIDDEN.has(m[0].toLowerCase()) && /^[(.]/.test(after))
    )
      out.push(m[0])
  }
  return out
}

/** Words in an expression that reach outside the sandbox (the server refuses them at Save). */
export const sandboxWords = (expr: string): string[] => [
  ...new Set(words(expr)),
]

const badName = (n: string) => !IDENT_RE.test(n) || RESERVED.has(n)

/** Quick local checks so the dialog can say what is missing before it asks the server. */
export const toolProblems = (tool: FormulaTool): string[] => {
  const out: string[] = []
  if (!TOOL_NAME_RE.test(tool.name) || BUILTIN.has(tool.name))
    out.push(
      'The tool name is 2 to 40 characters: lowercase letters, digits and "_", starting with a letter, and not a built-in tool name.',
    )
  if (!tool.description.trim())
    out.push(
      'Say what the tool does: the agent reads this to decide when to use it.',
    )
  const names = used(tool)
  tool.inputs.forEach((i) => {
    if (badName(i.name)) out.push(`Input name "${i.name}" is not valid.`)
    if (i.required === false && (i.default === undefined || i.default === ''))
      out.push(`Input "${i.name}" is optional, so it needs a default value.`)
  })
  tool.steps.forEach((s) => {
    if (badName(s.id)) out.push(`Step name "${s.id}" is not valid.`)
    if (s.kind === 'calc' && !s.expr?.trim())
      out.push(`Step "${s.id}": write the calculation.`)
    if (s.kind === 'lookup') {
      if (!s.table) out.push(`Step "${s.id}": choose a table.`)
      if (!s.key?.trim())
        out.push(`Step "${s.id}": say which value is the key.`)
    }
    if (s.kind === 'rules') {
      if (!s.rules?.length) out.push(`Step "${s.id}": add at least one rule.`)
      s.rules?.forEach((r) => {
        if (
          !Object.keys(r.then).length ||
          Object.values(r.then).some((v) => !v.trim())
        )
          out.push(`Rule ${r.id} in "${s.id}": give each value an expression.`)
      })
    }
    ;[
      s.expr,
      s.key,
      ...(s.rules ?? []).flatMap((r) => [r.when, ...Object.values(r.then)]),
    ].forEach((e) =>
      sandboxWords(e ?? '').forEach((w) =>
        out.push(
          `"${w}" is not allowed: formulas cannot read files, call the network or run code.`,
        ),
      ),
    )
  })
  if (new Set(names).size !== names.length)
    out.push('Input and step names must all be different.')
  if (!tool.result.length) out.push('Add at least one result value.')
  tool.result.forEach((r) => {
    if (badName(r.name)) out.push(`Result name "${r.name}" is not valid.`)
    if (!r.expr.trim()) out.push(`Result "${r.name}": say how to work it out.`)
    sandboxWords(r.expr).forEach((w) =>
      out.push(
        `"${w}" is not allowed: formulas cannot read files, call the network or run code.`,
      ),
    )
  })
  if (new Set(tool.result.map((r) => r.name)).size !== tool.result.length)
    out.push('Result names must all be different.')
  return out
}

/** Sample inputs for the tester, as typed text per input; defaults prefilled. */
export const sampleDefaults = (
  tool: Pick<FormulaTool, 'inputs'>,
): Record<string, string> =>
  Object.fromEntries(
    tool.inputs.map((i) => [
      i.name,
      i.default === undefined ? '' : String(i.default),
    ]),
  )

/** Typed sample values from the tester's text boxes. Empty optional inputs are left out. */
export const sampleInputs = (
  tool: Pick<FormulaTool, 'inputs'>,
  text: Record<string, string>,
): { error?: string; inputs: Record<string, unknown> } => {
  const inputs: Record<string, unknown> = {}
  for (const i of tool.inputs) {
    const raw = (text[i.name] ?? '').trim()
    if (raw === '') {
      if (i.required !== false)
        return { error: `Give a value for ${i.name}.`, inputs }
      continue
    }
    if (i.type === 'string') inputs[i.name] = text[i.name]
    else if (i.type === 'boolean') {
      if (!['false', 'no', 'true', 'yes'].includes(raw.toLowerCase()))
        return { error: `${i.name} must be yes or no.`, inputs }
      inputs[i.name] = ['true', 'yes'].includes(raw.toLowerCase())
    } else {
      const n = Number(raw.replace(/,/g, ''))
      if (!Number.isFinite(n) || (i.type === 'integer' && !Number.isInteger(n)))
        return {
          error: `${i.name} must be a ${i.type === 'integer' ? 'whole number' : 'number'}.`,
          inputs,
        }
      inputs[i.name] = n
    }
  }
  return { inputs }
}

/** One plain sentence about what a tool takes and gives, for the list. */
export const toolSummary = (tool: FormulaTool): string => {
  const ins = tool.inputs.map((i) => i.name).join(', ') || 'nothing'
  const outs = tool.result.map((r) => r.name).join(', ')
  return `Takes ${ins}; gives ${outs}.`
}

export const sameTool = (a: FormulaTool, b: FormulaTool): boolean =>
  JSON.stringify(a) === JSON.stringify(b)

/** Value text of a tested result, for display. */
export const showValue = (v: unknown): string =>
  v === null || v === undefined || v === ''
    ? '(empty)'
    : typeof v === 'string'
      ? v
      : JSON.stringify(v)
