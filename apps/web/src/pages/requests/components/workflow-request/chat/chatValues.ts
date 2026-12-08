// Puts the chat agent's values into the form model, in the shape each control stores.
import {
  updateCurrencyFieldValue,
  updatePhoneFieldValue,
} from '@/pages/form-builder/helpers/runtimeFieldAdapter'
import {
  type FieldOption,
  getFieldOptions,
  selectOptionStoredValue,
} from '../utils/fieldRendering'

type Model = Record<string, any>

const typeOf = (field: any) => String(field?.type || '').toUpperCase()

export const isEmpty = (value: unknown) =>
  value === undefined ||
  value === null ||
  value === '' ||
  (Array.isArray(value) && value.length === 0)

const same = (a: unknown, b: unknown) =>
  (isEmpty(a) && isEmpty(b)) || JSON.stringify(a) === JSON.stringify(b)

export const flatFields = (panels: any[]): any[] =>
  (panels || []).flatMap((panel) => panel?.fields || [])

// The agent answers with an option's name; the form stores its value.
const stored = (name: unknown, options: FieldOption[]): string => {
  const wanted = String(name).trim().toLowerCase()
  const option = options.find((o) => o.name.trim().toLowerCase() === wanted)
  return option ? selectOptionStoredValue(option, options) : String(name)
}

export const toStoredValue = (
  field: any,
  value: unknown,
  previous?: unknown,
): unknown => {
  switch (typeOf(field)) {
    case 'SINGLE_CHOICE':
    case 'SINGLE_SELECT':
      return stored(value, getFieldOptions(field))
    case 'MULTIPLE_CHOICE':
    case 'MULTI_SELECT': {
      const options = getFieldOptions(field)
      return (Array.isArray(value) ? value : [value]).map((v) =>
        stored(v, options),
      )
    }
    case 'CURRENCY_AMOUNT':
      return updateCurrencyFieldValue(previous, value as number, field)
    case 'PHONE_NUMBER':
      return updatePhoneFieldValue(previous, String(value), field)
    case 'DYNAMIC_TABLE':
    case 'TABLE': {
      const columns: any[] = field?.settings?.specific?.tableColumns || []
      const earlier = Array.isArray(previous) ? previous : []
      return (Array.isArray(value) ? value : []).map((row: Model, i) => {
        const next: Model = {
          _rowId: earlier[i]?._rowId || crypto.randomUUID(),
          ...earlier[i],
        }
        for (const [id, cell] of Object.entries(row || {})) {
          const column = columns.find((c) => String(c.id || c.jsonId) === id)
          if (column && !isEmpty(cell))
            next[id] = toStoredValue(column, cell, next[id])
        }
        return next
      })
    }
    default:
      return value
  }
}

/**
 * Fields the person changed themself: different from what the form started with
 * and from what the chat last put there. The chat never overwrites them.
 */
export const editedFieldIds = (
  panels: any[],
  model: Model,
  start: Model,
  filled: Model,
): string[] =>
  flatFields(panels)
    .map((field) => String(field.id))
    .filter(
      (id) =>
        !same(model[id], start[id]) &&
        !(id in filled && same(model[id], filled[id])),
    )

/** The changes one turn makes to the form. */
export const chatPatch = (
  panels: any[],
  model: Model,
  values: Record<string, unknown>,
  edited: string[],
): Model => {
  const patch: Model = {}
  for (const field of flatFields(panels)) {
    const id = String(field.id)
    const value = values[id]
    if (isEmpty(value) || edited.includes(id)) continue
    patch[id] = toStoredValue(field, value, model[id])
  }
  return patch
}

/** The form as sent to the agent: only what is filled, without files. */
export const screenValues = (panels: any[], model: Model): Model => {
  const out: Model = {}
  for (const field of flatFields(panels)) {
    const value = model[field.id]
    if (isEmpty(value) || typeOf(field).endsWith('_UPLOAD')) continue
    out[field.id] = value
  }
  return out
}
