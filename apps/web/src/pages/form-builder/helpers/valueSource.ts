import type { Question } from '../store/formStore'

// The new field panel's Fill data tab asks one question, "Value comes from",
// where the old panel asks two or three ("Start with", "Fill Value",
// "Auto-Generate Number"). Each choice here reads and writes the same
// settings the old panel saves, so a form saves the same in both UIs.

type Specific = Question['settings']['specific']

export type ValueSourceId =
  | 'auto'
  | 'copy'
  | 'dateCopy'
  | 'email'
  | 'fixed'
  | 'fname'
  | 'none'
  | 'now'
  | 'reqno'
  | 'shift'
  | 'table'
  | 'today'
  | 'uname'
  | 'year'

export interface ValueSourceOption {
  description?: string
  group: 'auto' | 'elsewhere' | 'people'
  id: ValueSourceId
  name: string
}

const TEXT_FILL: Partial<Record<ValueSourceId, string>> = {
  auto: 'AUTO_GENERATE',
  copy: 'ASSIGN_PARENT_FIELD',
  email: 'USER_EMAIL',
  fname: 'USER_NAME',
  reqno: 'REQUEST_NO',
  table: 'MASTER',
  uname: 'LOGIN_NAME',
  year: 'CURRENT_YEAR',
}

const none: ValueSourceOption = {
  group: 'people',
  id: 'none',
  name: 'None, people type it',
}
const fromTable: ValueSourceOption = {
  description: 'Look up a row in a master table',
  group: 'elsewhere',
  id: 'table',
  name: 'From a table',
}
const copyField: ValueSourceOption = {
  description: 'Same answer as another field',
  group: 'elsewhere',
  id: 'copy',
  name: 'Copy from another field',
}

/** The choices for a field type; empty when the type has no fill setting. */
export const valueSourceOptions = (type: string): ValueSourceOption[] => {
  if (type === 'SHORT_TEXT')
    return [
      none,
      { group: 'auto', id: 'fixed', name: 'A fixed value' },
      {
        description: 'e.g. VEN-0001',
        group: 'auto',
        id: 'auto',
        name: 'Generated automatically',
      },
      { group: 'auto', id: 'email', name: "Logged in user's email" },
      { group: 'auto', id: 'fname', name: "Logged in user's first name" },
      { group: 'auto', id: 'uname', name: "Logged in user's name" },
      { group: 'auto', id: 'year', name: 'Current year' },
      { group: 'auto', id: 'reqno', name: 'Workflow Request No' },
      fromTable,
      copyField,
    ]
  if (type === 'NUMBER' || type === 'COUNTER')
    return [
      none,
      { group: 'auto', id: 'fixed', name: 'A fixed number' },
      {
        description: 'e.g. 1, 2, 3',
        group: 'auto',
        id: 'auto',
        name: 'Generated automatically',
      },
      ...(type === 'NUMBER' ? [fromTable, copyField] : []),
    ]
  if (type === 'DATE' || type === 'DATE_TIME')
    return [
      none,
      {
        group: 'auto',
        id: 'fixed',
        name: type === 'DATE' ? 'A fixed date' : 'A fixed date and time',
      },
      { group: 'auto', id: 'today', name: "Today's date" },
      {
        description: 'Yesterday for an overnight shift before it ends',
        group: 'auto',
        id: 'shift',
        name: 'Shift date',
      },
      fromTable,
      copyField,
      {
        description: 'Days added or taken away',
        group: 'elsewhere',
        id: 'dateCopy',
        name: 'Another date, plus or minus days',
      },
    ]
  if (type === 'TIME')
    return [
      none,
      { group: 'auto', id: 'fixed', name: 'A fixed time' },
      { group: 'auto', id: 'now', name: 'The current time' },
      fromTable,
      copyField,
    ]
  return []
}

const isEmpty = (v: unknown) => v === undefined || v === null || v === ''

/**
 * What the field's saved settings mean as one choice. `picked` is the choice
 * made in this panel, so "A fixed value" stays chosen while its box is still
 * empty (an empty fixed value saves the same as "None").
 */
export const readValueSource = (
  type: string,
  s: Specific,
  picked?: ValueSourceId | null,
): ValueSourceId => {
  const fill = s.fillValueType || 'CUSTOM'
  let id: ValueSourceId = 'none'
  if (fill !== 'CUSTOM') {
    const hit = (Object.keys(TEXT_FILL) as ValueSourceId[]).find(
      (k) => TEXT_FILL[k] === fill,
    )
    id = hit ?? 'none'
  } else if (type === 'NUMBER' || type === 'COUNTER') {
    if (s.autoGenerateValue?.enabled) id = 'auto'
    else if (!isEmpty(s.customDefaultValue)) id = 'fixed'
  } else if (type === 'DATE' || type === 'DATE_TIME') {
    const d = s.dateDefaultValueType || 'CUSTOM'
    if (d === 'TODAY') id = 'today'
    else if (d === 'SHIFT_DATE') id = 'shift'
    else if (d === 'PARENT_FIELD') id = 'dateCopy'
    else if (!isEmpty(s.defaultValue)) id = 'fixed'
  } else if (type === 'TIME') {
    const t = s.timeDefaultValueType || 'CUSTOM'
    if (t === 'NOW') id = 'now'
    else if (t === 'CUSTOM' && !isEmpty(s.defaultValue)) id = 'fixed'
  } else if (!isEmpty(s.customDefaultValue)) id = 'fixed'

  // An empty fixed value reads as None; keep the panel's own pick then.
  if (id === 'none' && picked === 'fixed') return 'fixed'
  const known = valueSourceOptions(type).some((o) => o.id === id)
  return known ? id : 'none'
}

/** The settings to save for a choice, in the keys the old panel uses. */
export const writeValueSource = (
  type: string,
  id: ValueSourceId,
  s: Specific,
): Partial<Specific> => {
  const fill = TEXT_FILL[id]
  const isNum = type === 'NUMBER' || type === 'COUNTER'
  const autoOff = s.autoGenerateValue
    ? { autoGenerateValue: { ...s.autoGenerateValue, enabled: false } }
    : {}

  if (fill && !(isNum && id === 'auto')) {
    return {
      fillValueType: fill as Specific['fillValueType'],
      ...(isNum ? autoOff : {}),
    }
  }

  if (type === 'SHORT_TEXT') {
    return id === 'none'
      ? { customDefaultValue: '', fillValueType: 'CUSTOM' }
      : { fillValueType: 'CUSTOM' }
  }
  if (isNum) {
    if (id === 'auto')
      return {
        autoGenerateValue: {
          prefix: s.autoGenerateValue?.prefix ?? '',
          suffix: s.autoGenerateValue?.suffix ?? '',
          enabled: true,
        },
        fillValueType: 'CUSTOM',
      }
    return {
      ...autoOff,
      ...(id === 'none' ? { customDefaultValue: undefined } : {}),
      fillValueType: 'CUSTOM',
    }
  }
  if (type === 'DATE' || type === 'DATE_TIME') {
    const date: Record<string, Specific['dateDefaultValueType']> = {
      dateCopy: 'PARENT_FIELD',
      fixed: 'CUSTOM',
      none: 'CUSTOM',
      shift: 'SHIFT_DATE',
      today: 'TODAY',
    }
    return {
      dateDefaultValueType: date[id] ?? 'CUSTOM',
      ...(id === 'none' ? { defaultValue: '' } : {}),
      fillValueType: 'CUSTOM',
    }
  }
  if (type === 'TIME') {
    const time: Record<string, Specific['timeDefaultValueType']> = {
      fixed: 'CUSTOM',
      none: 'NONE',
      now: 'NOW',
    }
    return {
      fillValueType: 'CUSTOM',
      timeDefaultValueType: time[id] ?? 'NONE',
    }
  }
  return {}
}
