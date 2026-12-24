import { getField } from '@/helpers/new-field'
import {
  type FormLayout,
  generateId,
  type LogicRule,
  type Panel,
  type Question,
  type QuestionType,
  type QuestionWidth,
} from '@/pages/form-builder/store/formStore'

/**
 * "Build with code": the form as short JSON people can read and edit. It
 * holds what the canvas shows (sections, fields, choices, columns, section
 * logic). Applying it changes only those things: every other setting of a
 * field (fill data, rules, lookups, validation...) stays as it was, and a new
 * field starts with the same defaults as one dragged from the field library.
 */

export type CodeColumn = { id?: string; label: string; type: string }

export type CodeField = {
  choices?: string[]
  columns?: CodeColumn[]
  hint?: string
  id?: string
  instruction?: string
  label: string
  placeholder?: string
  required?: boolean
  type: string
  width?: CodeWidth
}

export type CodeLogic = {
  action: LogicRule['action']
  condition?: LogicRule['condition']
  field?: string
  value?: unknown
}

export type CodeSection = {
  description?: string
  fields: CodeField[]
  id?: string
  logic?: CodeLogic[]
  name: string
}

export type CodeWidth = '1/2' | '1/3' | '1/4' | 'full'

export type FormCode = {
  layout: string
  name: string
  sections: CodeSection[]
}

export type FormCodeSource = {
  layout: FormLayout
  name: string
  panels: Panel[]
}

export const CHOICE_TYPES: QuestionType[] = [
  'SINGLE_SELECT',
  'MULTI_SELECT',
  'SINGLE_CHOICE',
  'MULTIPLE_CHOICE',
]
export const TABLE_TYPES: QuestionType[] = ['TABLE', 'DYNAMIC_TABLE']

export const FIELD_TYPES: QuestionType[] = [
  'SHORT_TEXT',
  'LONG_TEXT',
  'NUMBER',
  'DATE',
  'TIME',
  'DATE_TIME',
  'SINGLE_SELECT',
  'MULTI_SELECT',
  'SINGLE_CHOICE',
  'MULTIPLE_CHOICE',
  'TABLE',
  'DYNAMIC_TABLE',
  'MATRIX',
  'FILL_IN_THE_BLANKS',
  'SIGNATURE',
  'FILE_UPLOAD',
  'CURRENCY_AMOUNT',
  'PHONE_NUMBER',
  'HEADING',
  'DIVIDER',
  'LABEL',
  'PARAGRAPH',
  'RATING',
  'OPINION_SCALE',
  'COUNTER',
  'CALCULATED',
  'COUNTRY_CODE',
  'ADDRESS',
  'FULL_NAME',
  'EMAIL',
  'PASSWORD',
  'TEXT_BUILDER',
  'URL',
  'YES_NO_TOGGLE',
  'SCORE',
  'IMAGE_UPLOAD',
  'CONSENT',
  'SERIAL_NUMBER',
  'CHIPS',
  'IMAGE',
  'JSON_EDITOR',
  'NESTED_LIST',
  'POPUP',
  'TABS',
  'LOGIN_AUTHENTICATION',
  'CURRENCY',
]

export const LAYOUTS: FormLayout[] = [
  'SINGLE',
  'CLASSIC',
  'CONVERSATIONAL',
  'ACCORDION',
  'CARD',
  'TAB',
]

const ACTIONS: LogicRule['action'][] = [
  'SHOW',
  'HIDE',
  'ENABLE',
  'DISABLE',
  'REQUIRE',
]
const CONDITIONS: LogicRule['condition'][] = [
  'IS',
  'IS_NOT',
  'CONTAINS',
  'NOT_CONTAINS',
  'EMPTY',
  'NOT_EMPTY',
  'GT',
  'LT',
]

const WIDTH_TO_CODE: Record<QuestionWidth, CodeWidth> = {
  'col-3': '1/4',
  'col-4': '1/3',
  'col-6': '1/2',
  'col-12': 'full',
}
const CODE_TO_WIDTH: Record<CodeWidth, QuestionWidth> = {
  '1/2': 'col-6',
  '1/3': 'col-4',
  '1/4': 'col-3',
  'full': 'col-12',
}

/** The specific settings this file reads and writes. */
type SpecificBag = {
  [key: string]: unknown
  customOptions?: string
  optionsType?: string
  separateOptionsUsing?: string
  tableColumns?: TableColumn[]
}

type TableColumn = {
  [key: string]: unknown
  id: string
  name?: string
  size?: string
  type: string
}

const specificOf = (q: Question) =>
  (q.settings?.specific || {}) as unknown as SpecificBag

const isChoice = (type: string) => CHOICE_TYPES.includes(type as QuestionType)
const isTable = (type: string) => TABLE_TYPES.includes(type as QuestionType)

/** Choices typed into the field (not read from a table, repository...). */
const ownsChoices = (q: Question) => {
  const source = specificOf(q).optionsType
  return isChoice(q.type) && (!source || source === 'CUSTOM')
}

const choiceSeparator = (q: Question) =>
  specificOf(q).separateOptionsUsing === 'COMMA' ? ',' : '\n'

export const readChoices = (q: Question): string[] =>
  String(specificOf(q).customOptions || '')
    .split(choiceSeparator(q))
    .map((x) => x.trim())
    .filter(Boolean)

const fieldToCode = (q: Question): CodeField => {
  const g = (q.settings?.general || {}) as Question['settings']['general']
  const out: CodeField = {
    id: q.id,
    label: q.label || '',
    type: q.type,
  }
  if (g.size && WIDTH_TO_CODE[g.size]) out.width = WIDTH_TO_CODE[g.size]
  if (q.settings?.validation?.fieldRule === 'REQUIRED') out.required = true
  if (g.placeholder) out.placeholder = g.placeholder
  if (g.tooltip) out.hint = g.tooltip
  if (g.description) out.instruction = g.description
  if (ownsChoices(q)) out.choices = readChoices(q)
  if (isTable(q.type)) {
    out.columns = (specificOf(q).tableColumns || []).map((c) => ({
      id: c.id,
      label: c.name || '',
      type: c.type,
    }))
  }
  return out
}

const panelToCode = (p: Panel): CodeSection => {
  const out: CodeSection = {
    fields: (p.fields || []).map(fieldToCode),
    id: p.id,
    name: p.settings?.title || '',
  }
  if (p.settings?.description) out.description = p.settings.description
  if (p.settings?.logic?.length) {
    out.logic = p.settings.logic.map((r) => ({
      action: r.action,
      condition: r.condition,
      field: r.fieldId,
      value: r.value,
    }))
  }
  return out
}

export const toFormCode = (form: FormCodeSource): FormCode => ({
  layout: form.layout,
  name: form.name,
  sections: form.panels.map(panelToCode),
})

export const formCodeText = (form: FormCodeSource) =>
  JSON.stringify(toFormCode(form), null, 2)

type CheckResult =
  { code: FormCode; error?: never } | { code?: never; error: string }

const isObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

/** Reads the code and says, in plain words, the first thing that is wrong. */
export const checkFormCode = (text: string): CheckResult => {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch (error) {
    return {
      error: `This is not valid JSON: ${(error as Error).message}. Check for a missing comma, quote or bracket.`,
    }
  }
  const bad = (error: string): CheckResult => ({ error })
  if (!isObject(data)) return bad('The code must be one object, { ... }.')
  if (typeof data.name !== 'string' || !data.name.trim())
    return bad('The form needs a "name".')
  if (data.layout !== undefined && !LAYOUTS.includes(data.layout as FormLayout))
    return bad(`"layout" must be one of ${LAYOUTS.join(', ')}.`)
  if (!Array.isArray(data.sections) || data.sections.length === 0)
    return bad('"sections" must be a list with at least one section.')

  const ids = new Set<string>()
  for (const [i, s] of data.sections.entries()) {
    const where = `Section ${i + 1}`
    if (!isObject(s)) return bad(`${where} must be an object.`)
    if (typeof s.name !== 'string') return bad(`${where} needs a "name".`)
    if (!Array.isArray(s.fields))
      return bad(`${where}: "fields" must be a list.`)
    for (const [j, f] of s.fields.entries()) {
      const w = `${where}, field ${j + 1}`
      if (!isObject(f)) return bad(`${w} must be an object.`)
      if (typeof f.label !== 'string') return bad(`${w} needs a "label".`)
      if (!FIELD_TYPES.includes(f.type as QuestionType))
        return bad(`${w}: "${String(f.type)}" is not a field type.`)
      if (f.id !== undefined) {
        if (typeof f.id !== 'string' || !f.id)
          return bad(`${w}: "id" must be text.`)
        if (ids.has(f.id)) return bad(`${w}: id ${f.id} is used twice.`)
        ids.add(f.id)
      }
      if (
        f.width !== undefined &&
        !Object.keys(CODE_TO_WIDTH).includes(f.width as string)
      )
        return bad(`${w}: "width" must be 1/4, 1/3, 1/2 or full.`)
      if (f.required !== undefined && typeof f.required !== 'boolean')
        return bad(`${w}: "required" must be true or false.`)
      for (const key of ['hint', 'instruction', 'placeholder']) {
        if (f[key] !== undefined && typeof f[key] !== 'string')
          return bad(`${w}: "${key}" must be text.`)
      }
      if (
        f.choices !== undefined &&
        (!Array.isArray(f.choices) ||
          f.choices.some((c) => typeof c !== 'string'))
      )
        return bad(
          `${w}: "choices" must be a list of text, like ["Yes", "No"].`,
        )
      if (f.choices !== undefined && !isChoice(f.type as string))
        return bad(`${w}: only choice fields have "choices".`)
      if (f.columns !== undefined) {
        if (!isTable(f.type as string))
          return bad(`${w}: only tables have "columns".`)
        if (!Array.isArray(f.columns))
          return bad(`${w}: "columns" must be a list.`)
        for (const [k, c] of f.columns.entries()) {
          if (!isObject(c) || typeof c.label !== 'string' || !c.label.trim())
            return bad(`${w}, column ${k + 1} needs a "label".`)
          if (!FIELD_TYPES.includes(c.type as QuestionType))
            return bad(
              `${w}, column ${k + 1}: "${String(c.type)}" is not a column type.`,
            )
        }
      }
    }
  }
  for (const [i, s] of (data.sections as Record<string, unknown>[]).entries()) {
    if (s.logic === undefined) continue
    const where = `Section ${i + 1} logic`
    if (!Array.isArray(s.logic)) return bad(`${where} must be a list.`)
    for (const [j, r] of s.logic.entries()) {
      const rule = `${where}, rule ${j + 1}`
      if (!isObject(r) || !ACTIONS.includes(r.action as LogicRule['action']))
        return bad(`${rule}: "action" must be ${ACTIONS.join(', ')}.`)
      if (
        r.condition !== undefined &&
        !CONDITIONS.includes(r.condition as LogicRule['condition'])
      )
        return bad(
          `${rule}: "condition" must be one of ${CONDITIONS.join(', ')}.`,
        )
      if (r.field !== undefined && !ids.has(String(r.field)))
        return bad(
          `${rule} uses field ${String(r.field)}, which is not in the form.`,
        )
    }
  }
  return { code: data as unknown as FormCode }
}

const sameList = (a: unknown[], b: unknown[]) =>
  JSON.stringify(a) === JSON.stringify(b)

const applyField = (prev: Question | undefined, f: CodeField): Question => {
  // A field keeps all its settings while its type stays the same.
  const base: Question =
    prev && prev.type === f.type
      ? prev
      : ({
          ...(getField(f.type) as Question),
          ...(prev ? { id: prev.id } : f.id ? { id: f.id } : {}),
        } as Question)
  const general = { ...base.settings.general }
  const specific: SpecificBag = { ...specificOf(base) }
  const validation = { ...base.settings.validation }

  if (f.width) general.size = CODE_TO_WIDTH[f.width]
  // Left out of the code: empty (only written when it had a value).
  const setText = (
    key: 'description' | 'placeholder' | 'tooltip',
    value: string | undefined,
  ) => {
    if (value !== undefined) general[key] = value
    else if (general[key]) general[key] = ''
  }
  setText('placeholder', f.placeholder)
  setText('tooltip', f.hint)
  setText('description', f.instruction)
  if (f.required) validation.fieldRule = 'REQUIRED'
  else if (validation.fieldRule === 'REQUIRED')
    validation.fieldRule = 'OPTIONAL'

  if (
    f.choices &&
    !sameList(f.choices, ownsChoices(base) ? readChoices(base) : [])
  ) {
    specific.optionsType = 'CUSTOM'
    specific.customOptions = f.choices.join(
      specific.separateOptionsUsing === 'COMMA' ? ', ' : '\n',
    )
  }
  if (f.columns && isTable(f.type)) {
    const old: TableColumn[] = specific.tableColumns || []
    specific.tableColumns = f.columns.map((c) => {
      const was = c.id ? old.find((x) => x.id === c.id) : undefined
      if (was && was.type === c.type) return { ...was, name: c.label }
      return {
        id: was?.id || c.id || generateId(),
        name: c.label,
        size: was?.size || 'MEDIUM',
        type: c.type,
        settings: { specific: {}, validation: {} },
      }
    })
  }

  const next: Question = {
    ...base,
    label: f.label,
    settings: {
      ...base.settings,
      general,
      specific: specific as unknown as Question['settings']['specific'],
      validation,
    },
  }
  // Nothing written means nothing changed: keep the same object.
  return prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next
}

export type ApplyResult = {
  added: number
  fields: number
  layout: FormLayout
  name: string
  panels: Panel[]
  removed: number
}

/** The form after the code: existing sections and fields are matched by id. */
export const applyFormCode = (
  code: FormCode,
  form: FormCodeSource,
): ApplyResult => {
  const oldFields = new Map<string, Question>()
  const oldPanels = new Map<string, Panel>()
  form.panels.forEach((p) => {
    oldPanels.set(p.id, p)
    p.fields.forEach((q) => oldFields.set(q.id, q))
  })

  const panels: Panel[] = code.sections.map((s) => {
    const prev = s.id ? oldPanels.get(s.id) : undefined
    const fields = s.fields.map((f) =>
      applyField(f.id ? oldFields.get(f.id) : undefined, f),
    )
    const oldLogic = prev?.settings?.logic || []
    const logic: LogicRule[] = (s.logic || []).map((r, i) => {
      const was = oldLogic[i]
      // A rule the code did not change keeps its object (and any extra keys).
      if (
        was &&
        was.action === r.action &&
        (was.condition ?? undefined) === (r.condition ?? undefined) &&
        (was.fieldId ?? undefined) === (r.field ?? undefined) &&
        JSON.stringify(was.value) === JSON.stringify(r.value)
      )
        return was
      return {
        ...was,
        action: r.action,
        condition: r.condition || 'IS',
        fieldId: r.field || '',
        id: was?.id || generateId(),
        value: r.value ?? '',
      }
    })
    const settings: Panel['settings'] = {
      ...(prev?.settings || { description: '' }),
    }
    if ((settings.description || '') !== (s.description || ''))
      settings.description = s.description || ''
    if ((settings.title || '') !== s.name) settings.title = s.name
    if (logic.length) settings.logic = logic
    else if (settings.logic?.length) settings.logic = []
    const next: Panel = {
      ...(prev || { id: s.id || generateId() }),
      fields,
      settings,
    }
    return prev && JSON.stringify(prev) === JSON.stringify(next) ? prev : next
  })

  const ids = new Set(panels.flatMap((p) => p.fields.map((q) => q.id)))
  return {
    added: [...ids].filter((id) => !oldFields.has(id)).length,
    fields: ids.size,
    layout: (code.layout as FormLayout) || form.layout,
    name: code.name,
    panels,
    removed: [...oldFields.keys()].filter((id) => !ids.has(id)).length,
  }
}
