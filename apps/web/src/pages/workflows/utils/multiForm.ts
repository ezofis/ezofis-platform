/**
 * Multi-form workflows ("More than one form"): a request can have several forms, one tab each.
 * Saved as `settings.general.multiForm`; workflows without it keep the one-form flow.
 * The API reads the same JSON (WorkflowMultiForm.cs), so keep the keys in step with it.
 */

/** "By forms filled" condition: `block.settings.formConditions` with `conditionMode: 'FORMS'`. */
export interface FormsCondition {
  combine: 'ALL' | 'ANY'
  forms: string[]
  operator: 'FILLED' | 'NOT_FILLED'
}
export type MultiFormInitiateRule = 'ALL' | 'PICK'

export interface MultiFormItem {
  formId: string
  /** True = Required (every requester fills it); false = Optional (the requester picks it). */
  required: boolean
}

export type MultiFormPickMode = 'CUSTOM' | 'SINGLE'

export interface MultiFormSettings {
  enabled: boolean
  forms: MultiFormItem[]
  initiateRule: MultiFormInitiateRule
  /** Most optional forms the requester can pick when pickMode is CUSTOM. */
  maxPick: null | number
  pickMode: MultiFormPickMode
  /** Shown above the form cards on a new request. */
  question: string
}
/** One form's access at a stage: `block.settings.formAccess[]`. */
export interface StageFormAccess {
  access: StageFormAccessLevel
  formId: string
  mustComplete: boolean
  whenNotFilled: StageFormWhenNotFilled
}

export type StageFormAccessLevel = 'EDIT' | 'HIDDEN' | 'VIEW'

export type StageFormWhenNotFilled = 'HIDE' | 'SHOW'

export const FORMS_CONDITION_MODE = 'FORMS'

export const DEFAULT_MULTI_FORM_QUESTION = 'Which forms do you want to fill?'

export const EMPTY_MULTI_FORM: MultiFormSettings = {
  enabled: false,
  forms: [],
  initiateRule: 'PICK',
  maxPick: null,
  pickMode: 'CUSTOM',
  question: '',
}

const idOf = (value: unknown): null | string => {
  if (value === null || value === undefined) return null
  const text = String(
    typeof value === 'object' && value && 'id' in value
      ? (value as { id: unknown }).id
      : value,
  ).trim()
  return text && text !== '0' && text !== 'null' && text !== 'undefined'
    ? text
    : null
}

export const sameFormId = (a: unknown, b: unknown) => {
  const left = idOf(a)
  const right = idOf(b)
  return (
    left !== null &&
    right !== null &&
    left.toLowerCase() === right.toLowerCase()
  )
}

/** Reads `settings.general.multiForm`; anything missing or broken reads as the one-form default. */
export const parseMultiFormSettings = (raw: unknown): MultiFormSettings => {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_MULTI_FORM }
  const value = raw as Record<string, unknown>
  const forms: MultiFormItem[] = []
  if (Array.isArray(value.forms)) {
    for (const item of value.forms) {
      const id = idOf((item as Record<string, unknown>)?.formId)
      if (!id || forms.some((f) => sameFormId(f.formId, id))) continue
      forms.push({
        formId: id,
        required: Boolean((item as Record<string, unknown>).required),
      })
    }
  }
  // Older saves: "fill all forms" is the same as every form being Required, and "only one" is a
  // limit of 1. The builder now shows only Required / Optional and the "Most forms" number.
  if (value.initiateRule === 'ALL') for (const f of forms) f.required = true
  // The first form is the main form: every request fills it (title and preview come from it).
  if (forms[0]) forms[0].required = true
  const saved = Number(value.maxPick)
  const maxPick =
    value.pickMode === 'SINGLE'
      ? 1
      : Number.isInteger(saved) && saved > 0
        ? saved
        : null
  return {
    enabled: Boolean(value.enabled) && forms.length > 0,
    forms,
    initiateRule: 'PICK',
    maxPick,
    pickMode: maxPick === 1 ? 'SINGLE' : 'CUSTOM',
    question: typeof value.question === 'string' ? value.question : '',
  }
}

/** Sets the "Most forms the requester can pick" number; 1 makes the cards single choice. */
export const withMaxPick = (
  settings: MultiFormSettings,
  maxPick: null | number,
): MultiFormSettings => ({
  ...settings,
  maxPick,
  pickMode: maxPick === 1 ? 'SINGLE' : 'CUSTOM',
})

/** JSON to save; null keeps a never-used workflow free of the key. */
export const serializeMultiFormSettings = (settings: MultiFormSettings) =>
  !settings.enabled && settings.forms.length === 0
    ? null
    : {
        enabled: settings.enabled,
        forms: settings.forms.map((f) => ({
          formId: f.formId,
          required: f.required,
        })),
        initiateRule: settings.initiateRule,
        maxPick: settings.maxPick,
        pickMode: settings.maxPick === 1 ? 'SINGLE' : 'CUSTOM',
        question: settings.question.trim(),
      }

export const optionalForms = (settings: MultiFormSettings) =>
  settings.forms.filter((f) => !f.required)

/** Most optional forms one request can pick; null = no limit. */
export const effectiveMaxPick = (settings: MultiFormSettings) => {
  if (settings.initiateRule === 'ALL') return null
  if (settings.pickMode === 'SINGLE') return 1
  return settings.maxPick
}

/** The requester picks between cards (not "fill all") and the workflow has optional forms. */
export const requesterPicksForms = (settings: MultiFormSettings) =>
  settings.initiateRule === 'PICK' && optionalForms(settings).length > 0

/** Builder check of the "Most forms the requester can pick" box; null when fine. */
export const maxPickError = (settings: MultiFormSettings): null | string => {
  if (!settings.enabled || settings.initiateRule === 'ALL') return null
  const count = optionalForms(settings).length
  if (count === 0) return null
  const max = settings.maxPick
  if (max === null) return null
  if (!Number.isInteger(max) || max < 1)
    return 'Enter a whole number, 1 or more.'
  if (max > count)
    return `Only ${count} optional ${count === 1 ? 'form is' : 'forms are'} added to this workflow. Enter a number from 1 to ${count}.`
  return null
}

/** Builder check before save; null when fine. */
export const validateMultiFormSettings = (
  settings: MultiFormSettings,
): null | string => {
  if (!settings.enabled) return null
  if (settings.forms.length < 2)
    return 'Add at least one sub form, or switch Number of forms to One form.'
  return maxPickError(settings)
}

/** Checks the requester's choice on a new request; null when they can submit. */
export const validatePickedForms = (
  settings: MultiFormSettings,
  pickedFormIds: string[],
): null | string => {
  if (!requesterPicksForms(settings)) return null
  const picked = optionalForms(settings).filter((f) =>
    pickedFormIds.some((id) => sameFormId(id, f.formId)),
  ).length
  if (picked === 0)
    return settings.pickMode === 'SINGLE'
      ? 'Pick one form before you submit.'
      : 'Pick at least one form before you submit.'
  const max = effectiveMaxPick(settings)
  if (max !== null && picked > max)
    return max === 1
      ? 'You can pick only one form.'
      : `You can pick up to ${max} forms.`
  return null
}

/** A form in the workflow builder's pickers; `type` is the form's Form Type (WORKFLOW, EXTRA, ...). */
export interface TypedFormOption {
  id: unknown
  type?: null | string
}

const formTypeOf = (form: TypedFormOption) =>
  String(form.type ?? '')
    .trim()
    .toUpperCase()

/**
 * Forms a workflow can use. Forms have no type people choose: the workflow decides which form is the
 * main one and which are sub forms. Forms once saved as Sub form (EXTRA) count too; Master and SLA
 * forms hold reference data and are left out.
 */
const isUsableForm = (form: TypedFormOption) =>
  ['', 'EXTRA', 'WORKFLOW'].includes(formTypeOf(form))

/** Main form picker. The saved form stays listed even when it is a Master or SLA form. */
export const mainFormOptions = <T extends TypedFormOption>(
  forms: T[],
  selected?: unknown,
): T[] => forms.filter((f) => isUsableForm(f) || sameFormId(f.id, selected))

/** "Add a sub form" picker: any form not already in the workflow (`used`). */
export const extraFormOptions = <T extends TypedFormOption>(
  forms: T[],
  used: unknown[] = [],
): T[] =>
  forms.filter(
    (f) => isUsableForm(f) && !used.some((id) => sameFormId(f.id, id)),
  )

/** Forms filled on a new request: Must-fill forms, plus the picked ones (or all, for "fill all"). */
export const formsToFill = (
  settings: MultiFormSettings,
  pickedFormIds: string[],
): MultiFormItem[] =>
  settings.forms.filter(
    (f) =>
      f.required ||
      settings.initiateRule === 'ALL' ||
      pickedFormIds.some((id) => sameFormId(id, f.formId)),
  )

/**
 * Request title fields, in order: the first one with a value is the title. `requestTitleFields`
 * (multi-form workflows) or the single `requestTitleField`.
 */
export const requestTitleFieldsOf = (general: unknown): string[] => {
  const g = (general && typeof general === 'object' ? general : {}) as Record<
    string,
    unknown
  >
  const list = Array.isArray(g.requestTitleFields)
    ? g.requestTitleFields.map((f) => String(f ?? '').trim()).filter(Boolean)
    : []
  if (list.length > 0) return [...new Set(list)]
  const single = String(g.requestTitleField ?? '').trim()
  return single ? [single] : []
}

/** Several title fields have a value: use the first one, or join them all ("Asha - TN01 AB 1234"). */
export type RequestTitleMode = 'FIRST' | 'JOIN'

export const requestTitleModeOf = (general: unknown): RequestTitleMode =>
  (general as Record<string, unknown> | null)?.requestTitleMode === 'JOIN'
    ? 'JOIN'
    : 'FIRST'

/** The request title from the configured fields' values, in order; null when none has a value. */
export const composeRequestTitle = (
  values: unknown[],
  mode: RequestTitleMode,
): null | string => {
  const filled = values
    .map((v) => (v === null || v === undefined ? '' : String(v).trim()))
    .filter(Boolean)
  if (filled.length === 0) return null
  return mode === 'JOIN' ? filled.join(' - ') : filled[0]
}

/** A stage's field settings (Editable / Visible / Mandatory fields) for one of the other forms. */
export const STAGE_FIELD_SETTING_KEYS = [
  'formEditAccess',
  'formEditControls',
  'formSecureControls',
  'formVisibilityAccess',
  'mandatoryFields',
] as const

/**
 * The field settings a stage gives one form, in the shape the first form uses on the stage itself.
 * The first form keeps them on the stage (`settings.formEditAccess`, ...); the other forms keep them
 * in `settings.formFieldAccess[formId]`. The stage's users come along, for per-user rules.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type StageSettings = Record<string, any>

export const stageFieldSettingsFor = (
  settings: null | StageSettings | undefined,
  formId: string,
  isFirstForm: boolean,
): StageSettings => {
  const stage = settings || {}
  if (isFirstForm) return stage
  const map = (stage.formFieldAccess || {}) as Record<string, StageSettings>
  const key = Object.keys(map).find((k) => sameFormId(k, formId))
  return {
    selectedUsers: stage.selectedUsers,
    users: stage.users,
    ...(key ? map[key] : {}),
  }
}

export const parseStageFormAccess = (raw: unknown): StageFormAccess[] => {
  if (!Array.isArray(raw)) return []
  const list: StageFormAccess[] = []
  for (const item of raw) {
    const id = idOf((item as Record<string, unknown>)?.formId)
    if (!id || list.some((a) => sameFormId(a.formId, id))) continue
    const row = item as Record<string, unknown>
    const access: StageFormAccessLevel =
      row.access === 'EDIT'
        ? 'EDIT'
        : row.access === 'HIDDEN'
          ? 'HIDDEN'
          : 'VIEW'
    list.push({
      access,
      formId: id,
      mustComplete: access === 'EDIT' && Boolean(row.mustComplete),
      whenNotFilled: row.whenNotFilled === 'SHOW' ? 'SHOW' : 'HIDE',
    })
  }
  return list
}

/** A stage's access to one form; forms the stage didn't set are View only, and skipped when not filled. */
export const stageAccessFor = (
  access: StageFormAccess[],
  formId: string,
): StageFormAccess =>
  access.find((a) => sameFormId(a.formId, formId)) ?? {
    access: 'VIEW',
    formId,
    mustComplete: false,
    whenNotFilled: 'HIDE',
  }

/** What a stage's users get for one form, for the builder's "Check it" preview. */
export const stagePreview = (
  access: StageFormAccess,
  filled: boolean,
): 'EDIT' | 'EMPTY_EDIT' | 'EMPTY_VIEW' | 'HIDDEN' | 'NOT_FILLED' | 'VIEW' => {
  if (access.access === 'HIDDEN') return 'HIDDEN'
  if (filled) return access.access === 'EDIT' ? 'EDIT' : 'VIEW'
  if (access.whenNotFilled === 'HIDE') return 'NOT_FILLED'
  return access.access === 'EDIT' ? 'EMPTY_EDIT' : 'EMPTY_VIEW'
}

export const parseFormsCondition = (raw: unknown): FormsCondition => {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Record<
    string,
    unknown
  >
  const forms: string[] = []
  if (Array.isArray(value.forms)) {
    for (const f of value.forms) {
      const id = idOf(f)
      if (id && !forms.some((x) => sameFormId(x, id))) forms.push(id)
    }
  }
  return {
    combine: value.combine === 'ALL' ? 'ALL' : 'ANY',
    forms,
    operator: value.operator === 'NOT_FILLED' ? 'NOT_FILLED' : 'FILLED',
  }
}
