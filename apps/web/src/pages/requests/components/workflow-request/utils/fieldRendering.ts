// Shared helpers for turning a form-builder Question (see
// src/pages/form-builder/store/formStore.ts) into props for the app's
// existing @/components/base input components.

import dayjs from 'dayjs'
import formApi from '@/api/form/form'
import { evaluateFormRules } from '@/pages/form-builder/helpers/ruleEngine'
import {
  computeTableColumnTotals,
  ensureNormalizedRuntimeFormJson,
  evaluateTableRows,
  extractCurrencyCode,
  extractCurrencyNumericValue,
  extractPhoneInputString,
  formatRuntimeFieldDisplayValue,
  getEffectiveColumnLabel,
  getEffectiveFieldDescription,
  getEffectiveFieldLabel,
  getEffectiveFieldPlaceholder,
  getEffectiveFieldTooltip,
  getMatrixCellValue,
  getNormalizedMatrixConfig,
  hydrateFormModel,
  isFieldLabelHidden,
  isStructuredCurrencyValue,
  isStructuredPhoneValue,
  LEGACY_INLINE_FIELD_TYPES,
  resolveRuntimeFieldType,
  setMatrixCellValue,
  shouldShowTableSummaryRow,
  updateCurrencyFieldValue,
  updatePhoneFieldValue,
} from '@/pages/form-builder/helpers/runtimeFieldAdapter'
import {
  buildTableRowDefaults,
  hasMeaningfulTableRows,
} from '@/pages/form-builder/helpers/tableColumnDefaults'
import { getSessionTableUser } from '@/pages/form-builder/helpers/tableColumnUser'
import {
  getDateFieldDefault,
  getFileNameWithoutExtension,
  isFilenameField,
  sortIndexingFields,
} from '@/pages/requests/utils/repoFolderMetadata'
import { getCurrentFormUser } from '@/utils/currentFormUser'
import { parseFlexibleDate } from '@/utils/parseDate'

export {
  computeTableColumnTotals,
  ensureNormalizedRuntimeFormJson,
  evaluateTableRows,
  extractCurrencyCode,
  extractCurrencyNumericValue,
  extractPhoneInputString,
  formatRuntimeFieldDisplayValue,
  getEffectiveColumnLabel,
  getEffectiveFieldDescription,
  getEffectiveFieldLabel,
  getEffectiveFieldPlaceholder,
  getEffectiveFieldTooltip,
  getMatrixCellValue,
  getNormalizedMatrixConfig,
  hydrateFormModel,
  isFieldLabelHidden,
  isStructuredCurrencyValue,
  isStructuredPhoneValue,
  LEGACY_INLINE_FIELD_TYPES,
  resolveRuntimeFieldType,
  setMatrixCellValue,
  shouldShowTableSummaryRow,
  updateCurrencyFieldValue,
  updatePhoneFieldValue,
}

export interface DateTimeLimits {
  maxDate?: string
  maxTime?: string
  minDate?: string
  minTime?: string
}

// Translates a DATE/TIME/DATE_TIME field's settings.validation
// (dateLimitType/timeLimitType + offsets or fixed bounds, configured in
// QuestionSettings.tsx's "Date Limits"/"Time Limits" sections) into the
// minDate/maxDate/minTime/maxTime props InputDate/InputTime/InputDateTime
// already know how to enforce. MIN_*/MAX_* offsets are days (date, as in V5) or
// hours (time) from now; RANGE uses the fixed start/end values as-is.
export const getDateTimeLimits = (field: any): DateTimeLimits => {
  const validation = field?.settings?.validation || {}
  const limits: DateTimeLimits = {}

  switch (validation.dateLimitType) {
    case 'MIN_DATE':
      limits.minDate = dayjs()
        .add(validation.minDateOffset || 0, 'day')
        .format('YYYY-MM-DD')
      break
    case 'MAX_DATE': {
      const offset = Number(validation.maxDateOffset) || 0
      limits.maxDate = dayjs().add(offset, 'day').format('YYYY-MM-DD')
      // A positive number opens today up to that many days ahead only
      // (1 = today and tomorrow). 0 or a negative number only caps the latest
      // date, so past dates stay open (e.g. "no future dates").
      if (offset > 0) limits.minDate = dayjs().format('YYYY-MM-DD')
      break
    }
    case 'RANGE':
      if (validation.fixedStartDate) limits.minDate = validation.fixedStartDate
      if (validation.fixedEndDate) limits.maxDate = validation.fixedEndDate
      break
  }

  switch (validation.timeLimitType) {
    case 'MIN_TIME':
      limits.minTime = dayjs()
        .add(validation.minTimeOffset || 0, 'hour')
        .format('HH:mm')
      break
    case 'MAX_TIME':
      limits.maxTime = dayjs()
        .add(validation.maxTimeOffset || 0, 'hour')
        .format('HH:mm')
      break
    case 'RANGE':
      if (validation.fixedStartTime) limits.minTime = validation.fixedStartTime
      if (validation.fixedEndTime) limits.maxTime = validation.fixedEndTime
      break
  }

  return limits
}

// Resolves a SHORT_TEXT field's "Fill value" strategy (settings.specific
// .fillValueType, set in QuestionSettings.tsx's Specific tab) into the
// literal string to seed the form model with. MASTER/ASSIGN_PARENT_FIELD/
// REQUEST_NO need live form or workflow context this helper doesn't have,
// so they're left unseeded here and handled where that context exists.
export const resolveShortTextFillValue = (field: any): string | undefined => {
  const specific = field?.settings?.specific || {}
  const type = specific.fillValueType || 'CUSTOM'
  const session = getCurrentFormUser()

  switch (type) {
    case 'CUSTOM':
      return specific.customDefaultValue || undefined
    case 'AUTO_GENERATE': {
      const prefix = specific.autoGenerateValue?.prefix || 'Form'
      const suffix = specific.autoGenerateValue?.suffix || 'DATE_TIME'
      const now = dayjs()
      const stamp =
        suffix === 'DATE'
          ? now.format('YYYYMMDD')
          : suffix === 'TIME'
            ? now.format('HHmmss')
            : now.format('YYYYMMDDHHmmss')
      return `${prefix}_${stamp}`
    }
    case 'USER_EMAIL':
      return session.email || undefined
    case 'USER_NAME':
      return session.firstName || session.name.split(' ')[0] || undefined
    case 'LOGIN_NAME':
      return session.name || undefined
    case 'CURRENT_YEAR': {
      const now = dayjs()
      if (specific.yearType === 'FINANCIAL_YEAR') {
        return now.month() >= 3
          ? `${now.year()}-${now.year() + 1}`
          : `${now.year() - 1}-${now.year()}`
      }
      return String(now.year())
    }
    default:
      return undefined
  }
}

// True when a field's "Fill Value" pulls its value from a master table or from
// another field at runtime, so no static default should be seeded for it.
export const fillsFromElsewhere = (field: any): boolean => {
  const type = field?.settings?.specific?.fillValueType
  return type === 'MASTER' || type === 'ASSIGN_PARENT_FIELD'
}

// Turns a QR / barcode scan into a value valid for the field type
// (NUMBER/COUNTER -> number, DATE -> YYYY-MM-DD, DATE_TIME -> YYYY-MM-DD HH:mm).
// Returns undefined when the scan can't be read as that type, so the field
// keeps its current value instead of taking junk.
export const normalizeScannedValue = (
  fieldType: string,
  raw: unknown,
): number | string | undefined => {
  const text = String(raw ?? '').trim()
  if (!text) return undefined
  if (fieldType === 'NUMBER' || fieldType === 'COUNTER') {
    const n = Number(text.replace(/[\s,]/g, ''))
    return Number.isFinite(n) ? n : undefined
  }
  if (fieldType === 'DATE' || fieldType === 'DATE_TIME') {
    const parsed = parseFlexibleDate(text)
    if (!parsed) return undefined
    return fieldType === 'DATE_TIME'
      ? parsed.format('YYYY-MM-DD HH:mm')
      : parsed.format('YYYY-MM-DD')
  }
  return text
}

// Seeds formModel with each DATE/TIME/DATE_TIME field's configured default
// value (specific.dateDefaultValueType/timeDefaultValueType, set in
// QuestionSettings.tsx's "Default Value Mode") when a new request form is
// first opened. Every other field type/mode is left unseeded, matching prior
// behavior (formModel started as {}).
/**
 * What a select / text field fills itself in with when the form opens. "Filled in automatically" saved
 * without a choice (older forms) means the signed-in user's email.
 */
export const getAutoFillMode = (specific: any): string | undefined => {
  const mode = specific?.defaultValueInSelectField
  if (mode && mode !== 'NONE') return mode
  return specific?.defaultValueType === 'DYNAMIC' ? 'USER_EMAIL' : mode
}

export const buildInitialFormModel = (panels: any[]): Record<string, any> => {
  const model: Record<string, any> = {}

  for (const panel of panels || []) {
    for (const field of panel.fields || []) {
      const specific = field?.settings?.specific || {}
      const fieldType = resolveRuntimeFieldType(field)

      if (fieldType === 'TEXT_BUILDER') {
        // Default Content from the builder (HTML, or plain text from older forms).
        const raw = specific.defaultValue
        if (typeof raw === 'string' && raw.trim() !== '') {
          model[field.id] = raw
        }
      } else if (fieldType === 'NUMBER') {
        const raw = specific.customDefaultValue
        if (
          !fillsFromElsewhere(field) &&
          raw !== undefined &&
          raw !== null &&
          raw !== ''
        ) {
          model[field.id] = raw
        }
      } else if (fieldType === 'DATE' || fieldType === 'DATE_TIME') {
        if (fillsFromElsewhere(field)) continue
        const isToday =
          specific.dateDefaultValueType === 'TODAY' ||
          specific.dateDefaultValueType === 'CURRENT_DATE' ||
          specific.defaultValueInSelectField === 'CURRENT_DATE' ||
          specific.defaultValueInSelectField === 'TODAY'
        if (isToday) {
          model[field.id] =
            fieldType === 'DATE_TIME'
              ? dayjs().format('YYYY-MM-DD HH:mm')
              : dayjs().format('YYYY-MM-DD')
        } else if (
          (specific.dateDefaultValueType === 'CUSTOM' ||
            specific.defaultValue) &&
          specific.defaultValue &&
          // Older payloads store the mode name ("CUSTOM") here instead of a
          // date; seeding that would show "Invalid Date".
          dayjs(specific.defaultValue).isValid()
        ) {
          model[field.id] = String(specific.defaultValue).replace('T', ' ')
        }
      } else if (fieldType === 'TIME') {
        if (specific.timeDefaultValueType === 'NOW') {
          model[field.id] = dayjs().format('HH:mm')
        } else if (
          specific.timeDefaultValueType === 'CUSTOM' &&
          specific.defaultValue
        ) {
          model[field.id] = specific.defaultValue
        }
      } else if (
        fieldType === 'SINGLE_SELECT' ||
        fieldType === 'MULTI_SELECT' ||
        fieldType === 'SINGLE_CHOICE' ||
        fieldType === 'MULTIPLE_CHOICE'
      ) {
        // Filled in once, when the form opens, and only into a field the person can edit: a hidden
        // or read-only field is left empty. Clearing it later does not fill it again.
        const defaultMode =
          isFieldHidden(field) || isFieldReadOnly(field)
            ? undefined
            : getAutoFillMode(specific)
        if (defaultMode === 'USER_EMAIL') {
          const email = getCurrentFormUser().email
          if (email) {
            model[field.id] = email
          }
        } else if (defaultMode === 'USER_NAME') {
          const s = getCurrentFormUser()
          const name = `${s.firstName} ${s.lastName}`.trim()
          if (name) {
            model[field.id] = name
          }
        } else if (defaultMode === 'LOGIN_NAME') {
          const s = getCurrentFormUser()
          const loginName = s.name || s.email.split('@')[0] || ''
          if (loginName) {
            model[field.id] = loginName
          }
        } else if (specific.customDefaultValue) {
          model[field.id] = specific.customDefaultValue
        } else if (
          specific.defaultValueInSelectField &&
          // 'NONE' is the builder's "None" choice (no default), not a value.
          specific.defaultValueInSelectField !== 'NONE' &&
          specific.defaultValueInSelectField !== 'USER_EMAIL' &&
          specific.defaultValueInSelectField !== 'USER_NAME' &&
          specific.defaultValueInSelectField !== 'LOGIN_NAME'
        ) {
          model[field.id] = specific.defaultValueInSelectField
        } else {
          const optionsType = String(
            specific.optionsType || 'CUSTOM',
          ).toUpperCase()
          if (optionsType === 'CUSTOM' || optionsType === 'DYNAMIC') {
            const opts = getFieldOptions(field)
            if (opts.length === 1) {
              const val = selectOptionStoredValue(opts[0], opts)
              model[field.id] =
                fieldType === 'MULTI_SELECT' || fieldType === 'MULTIPLE_CHOICE'
                  ? [val]
                  : val
            }
          }
        }
      } else if (fieldType === 'SHORT_TEXT' || fieldType === 'FULL_NAME') {
        const defaultMode = getAutoFillMode(specific)
        if (defaultMode === 'USER_EMAIL') {
          const email = getCurrentFormUser().email
          if (email) {
            model[field.id] = email
          }
        } else if (defaultMode === 'USER_NAME') {
          const s = getCurrentFormUser()
          const name = `${s.firstName} ${s.lastName}`.trim()
          if (name) {
            model[field.id] = name
          }
        } else if (defaultMode === 'LOGIN_NAME') {
          const s = getCurrentFormUser()
          const loginName = s.name || s.email.split('@')[0] || ''
          if (loginName) {
            model[field.id] = loginName
          }
        } else {
          const resolved = resolveShortTextFillValue(field)
          if (resolved) model[field.id] = resolved
        }
      } else if (fieldType === 'COUNTER' || fieldType === 'RATING') {
        model[field.id] = 0
      } else if (fieldType === 'TABLE' || fieldType === 'DYNAMIC_TABLE') {
        const rowsType =
          specific.rowsType || specific.tableRowsType || 'ON_DEMAND'
        const fixedRowCount =
          specific.fixedRowCount || specific.tableFixedRowCount || 5
        if (rowsType === 'FIXED') {
          const tableColumns: any[] = specific.tableColumns || []
          const labelCol = tableColumns.find((c: any) => c.type === 'LABEL')
          const fixedRowLabels: any[] = specific.tableFixedRowLabels || []

          const sessionUser = getSessionTableUser()
          const fixedRows: Array<Record<string, unknown>> = []
          for (let idx = 0; idx < fixedRowCount; idx += 1) {
            const rowObj: Record<string, any> = {}
            if (labelCol) {
              const labelEntry = fixedRowLabels[idx]
              if (typeof labelEntry === 'string') {
                rowObj[labelCol.id] = labelEntry
              } else if (labelEntry && typeof labelEntry === 'object') {
                rowObj[labelCol.id] =
                  labelEntry[labelCol.id] ?? labelEntry.label ?? ''
              }
            }
            // Column defaults fill only cells the label seeding left empty
            Object.assign(
              rowObj,
              buildTableRowDefaults(
                tableColumns,
                fixedRows,
                sessionUser,
                rowObj,
              ),
            )
            fixedRows.push(rowObj)
          }
          model[field.id] = fixedRows
        } else {
          model[field.id] = [
            buildTableRowDefaults(
              specific.tableColumns || [],
              [],
              getSessionTableUser(),
            ),
          ]
        }
      }
    }
  }

  return model
}

export const getColumnSizeClass = (size?: string): string => {
  switch (size) {
    case 'col-3':
      return 'w-full sm:w-1/4'
    case 'col-4':
      return 'w-full sm:w-1/3'
    case 'col-6':
      return 'w-full sm:w-1/2'
    case 'col-12':
      return 'w-full'
    default:
      return 'w-full sm:w-1/2'
  }
}

export const isFieldRequired = (field: any): boolean =>
  field?.settings?.validation?.fieldRule === 'REQUIRED' ||
  Boolean(
    field?.isRequired ||
    field?.required ||
    field?.isMandatory ||
    field?.settings?.validation?.required,
  )

export const isFieldHidden = (field: any): boolean =>
  Boolean(field?.settings?.general?.hidden) ||
  field?.settings?.general?.visibility === 'HIDDEN' ||
  field?.hidden === true

export const isFieldReadOnly = (field: any): boolean =>
  resolveRuntimeFieldType(field) === 'CALCULATED' ||
  Boolean(field?.settings?.general?.readOnly) ||
  Boolean(field?.settings?.specific?.isReadOnly) ||
  Boolean(field?.settings?.validation?.readonlySettings?.isReadOnly) ||
  Boolean(field?.settings?.validation?.readonlySettings?.state) ||
  field?.settings?.general?.visibility === 'READ_ONLY' ||
  field?.settings?.general?.visibility === 'DISABLE' ||
  field?.readOnly === true ||
  field?.disabled === true

export interface FieldOption {
  id: string
  name: string
}

// Mirrors the CUSTOM/DYNAMIC options logic already used in
// src/pages/requests/components/request/components/sections/form/Form.tsx.
export const getFieldOptions = (field: any): FieldOption[] => {
  const specific = field?.settings?.specific
  const optionsType = specific?.optionsType

  if (optionsType === 'DYNAMIC') {
    const options = specific?.options || []
    return options.map((opt: any) =>
      typeof opt === 'string'
        ? { id: opt, name: opt }
        : {
            id: String(opt.id ?? opt.value ?? opt.name),
            name: String(opt.name ?? opt.label ?? opt.value),
          },
    )
  }

  // CUSTOM or default options parsing
  const splitType = specific?.separateOptionsUsing
  const raw: string = specific?.customOptions || ''
  if (!raw.trim()) {
    const rawType = String(field?.type || '').toUpperCase()
    if (rawType === 'YES_NO_TOGGLE' || rawType === 'YES_NO') {
      return [
        { id: 'Yes', name: 'Yes' },
        { id: 'No', name: 'No' },
      ]
    }
    if (rawType === 'LEGAL') {
      return [
        {
          id: 'I accept the Terms of Service',
          name: 'I accept the Terms of Service',
        },
      ]
    }
    return []
  }

  const parts =
    splitType === 'NEWLINE'
      ? raw.split(/\r?\n/)
      : splitType === 'COMMA'
        ? raw.split(',')
        : raw.includes('\n')
          ? raw.split(/\r?\n/)
          : raw.split(',')
  return parts
    .map((opt: string) => opt.trim())
    .filter(Boolean)
    .map((opt: string) => ({ id: opt, name: opt }))
}

// Configured dropdown options only — skips the placeholder Option 1/2/3
// list used when a field has no customOptions yet.
export const getConfiguredFieldOptions = (field: any): FieldOption[] => {
  const specific = field?.settings?.specific
  const optionsType = String(specific?.optionsType || 'CUSTOM').toUpperCase()
  const optionsSource = String(
    specific?.optionsSource || optionsType,
  ).toUpperCase()

  const isCustom =
    optionsType === 'CUSTOM' ||
    optionsSource === 'CUSTOM' ||
    (!specific?.optionsType && !specific?.optionsSource)

  if (!isCustom) {
    if (optionsType === 'DYNAMIC') return getFieldOptions(field)
    return []
  }

  const raw: string = specific?.customOptions || ''
  if (!String(raw).trim()) return []
  return getFieldOptions(field)
}

export interface MasterFormInfo {
  enabled: boolean
  masterFormColumn: string
  masterFormId: string
  masterFormParentColumn?: string
  showAllData?: boolean
}

export const getMasterFormInfo = (field: any): MasterFormInfo => {
  const fieldType = resolveRuntimeFieldType(field)
  const isSelect =
    fieldType === 'SINGLE_SELECT' ||
    fieldType === 'MULTI_SELECT' ||
    fieldType === 'SINGLE_CHOICE' ||
    fieldType === 'MULTIPLE_CHOICE'

  const specific = field?.settings?.specific || {}
  const aiSettings = field?.settings?.aiSettings || {}
  const optionsType = String(specific.optionsType || '').toUpperCase()
  const optionsSource = String(
    specific.optionsSource || optionsType,
  ).toUpperCase()

  const isMaster =
    optionsType === 'MASTER' ||
    optionsType === 'MASTER_TABLE' ||
    optionsSource === 'MASTER' ||
    optionsSource === 'MASTER_TABLE'

  const masterFormId = String(
    specific.masterFormId ||
      aiSettings.formControlValidate?.masterFormId ||
      specific.masterFormDetails?.masterFormId ||
      '',
  ).trim()

  const rawCol =
    specific.masterFormColumn ||
    aiSettings.formControlValidate?.masterFormColumn ||
    specific.columnName ||
    specific.masterFormDetails?.masterFormColumn ||
    ''

  const masterFormColumn = Array.isArray(rawCol)
    ? String(rawCol[0] || '').trim()
    : String(rawCol).trim()

  const masterFormParentColumn = String(
    specific.masterFormParentColumn || '',
  ).trim()
  const showAllData = Boolean(specific.showAllData)

  return {
    enabled: isSelect && isMaster && !!masterFormId,
    masterFormColumn,
    masterFormId,
    masterFormParentColumn,
    showAllData,
  }
}

// The column of THIS field's master that the parent field's value is matched
// against. A condition mapping for the parent wins; the parent's own master
// column only applies when both fields read the same master (a column id from
// another master, e.g. Plant's, never matches); otherwise the parent's label.
export const getParentMasterColumn = (field: any, parentField: any): string => {
  const mapped = (
    field?.settings?.specific?.masterFormConditionColumn || []
  ).find(
    (c: any) =>
      c?.masterColumn &&
      (c.formField === parentField?.id || c.formColumn === parentField?.id),
  )?.masterColumn
  if (mapped) return String(mapped)
  const own = getMasterFormInfo(field)
  const parent = getMasterFormInfo(parentField)
  const parentMasterId = String(
    parentField?.settings?.specific?.masterFormId || '',
  ).trim()
  const sameMaster = !parentMasterId || parentMasterId === own.masterFormId
  return (
    (sameMaster ? parent.masterFormColumn : '') ||
    parentField?.label ||
    parentField?.id ||
    ''
  )
}

const normalizeDictList = (raw: any): any[] => {
  if (!raw) return []
  let item = raw
  if (typeof item === 'string') {
    const trimmed = item.trim()
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        item = JSON.parse(trimmed)
      } catch {
        return []
      }
    } else {
      return []
    }
  }
  if (!item || typeof item !== 'object') return []

  const result: any[] = []
  if (Array.isArray(item)) {
    result.push(item)
  } else {
    result.push(item)
    if (item.fields) result.push(...normalizeDictList(item.fields))
    if (item.values) result.push(...normalizeDictList(item.values))
    if (item.data) result.push(...normalizeDictList(item.data))
    if (item.formData) result.push(...normalizeDictList(item.formData))
  }
  return result
}

export const extractScalarStrings = (val: any): string[] => {
  if (val === undefined || val === null || val === '') return []
  if (typeof val === 'number' || typeof val === 'boolean') return [String(val)]
  if (typeof val === 'string') {
    const trimmed = val.trim()
    if (!trimmed) return []
    if (
      (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
      (trimmed.startsWith('[') && trimmed.endsWith(']'))
    ) {
      try {
        const parsed = JSON.parse(trimmed)
        return extractScalarStrings(parsed)
      } catch {
        // Fall back to plain string
      }
    }
    return [trimmed]
  }
  if (Array.isArray(val)) {
    return val.flatMap(extractScalarStrings)
  }
  if (typeof val === 'object') {
    const candidate = val.id ?? val.value ?? val.name ?? val.label
    if (candidate !== undefined && candidate !== null && candidate !== val) {
      return extractScalarStrings(candidate)
    }
  }
  return []
}

// Several fields (and re-renders) ask for the same master form at once. The
// axios layer cancels identical in-flight requests, so without sharing, all but
// the last caller get a cancelled request. Share one promise per call for a
// short TTL instead.
const MASTER_CALL_TTL_MS = 30_000
const masterCallCache = new Map<string, { at: number; promise: Promise<any> }>()
export const cachedMasterCall = <T>(
  kind: string,
  masterFormId: string,
  call: () => Promise<T>,
): Promise<T> => {
  const key = `${kind}:${masterFormId}`
  const hit = masterCallCache.get(key)
  if (hit && Date.now() - hit.at < MASTER_CALL_TTL_MS) return hit.promise
  const promise = call().catch((err) => {
    masterCallCache.delete(key)
    throw err
  })
  masterCallCache.set(key, { at: Date.now(), promise })
  return promise
}

// Resolves a select field's "Condition Mappings" and chained cascading ancestors against the live form model.
export const buildMasterConditions = (
  field: any,
  model?: Record<string, any>,
  allFields?: any[],
): Array<{ masterColumn: string; value: any }> => {
  const cleanStr = (s?: string) =>
    s ? String(s).replace(/\*/g, ' ').replace(/\s+/g, ' ').trim() : ''

  const explicit: Array<{ masterColumn: string; value: any }> = (
    field?.settings?.specific?.masterFormConditionColumn || []
  )
    .filter((c: any) => (c?.formField || c?.formColumn) && c?.masterColumn)
    .map((c: any) => ({
      masterColumn: String(c.masterColumn),
      value: model?.[c.formField || c.formColumn],
    }))

  if (!allFields || allFields.length === 0) return explicit

  // Form fields already tied to a master column by an explicit mapping
  const mappedFormFields = new Set<string>(
    (field?.settings?.specific?.masterFormConditionColumn || [])
      .map((c: any) => String(c?.formField || c?.formColumn || ''))
      .filter(Boolean),
  )

  const chained: Array<{ masterColumn: string; value: any }> = []
  const visited = new Set<string>()
  if (field?.id) visited.add(String(field.id))
  if (field?.jsonId) visited.add(String(field.jsonId))

  let curr = field
  while (curr) {
    const parentRef =
      curr.settings?.specific?.masterFormParentColumn ||
      curr.settings?.specific?.parentFieldId ||
      curr.settings?.specific?.repositoryFieldParent
    if (!parentRef) break

    const refStr = String(parentRef).trim()
    const target = refStr.toLowerCase()
    const targetClean = cleanStr(refStr).toLowerCase()

    const pField = allFields.find((f: any) => {
      if (!f || f.id === curr.id) return false
      const fId = String(f.id || '')
      const fJsonId = String(f.jsonId || '')
      if (visited.has(fId) || (fJsonId && visited.has(fJsonId))) return false

      const fLabel = String(f.label || '')
      const fName = String(f.name || '')
      const fMasterCol = String(f.settings?.specific?.masterFormColumn || '')

      return (
        fId === refStr ||
        fId.toLowerCase() === target ||
        (fJsonId && (fJsonId === refStr || fJsonId.toLowerCase() === target)) ||
        fMasterCol.trim().toLowerCase() === target ||
        (fLabel && fLabel.trim().toLowerCase() === target) ||
        (fName && fName.trim().toLowerCase() === target) ||
        (fLabel && cleanStr(fLabel).toLowerCase() === targetClean) ||
        (fName && cleanStr(fName).toLowerCase() === targetClean)
      )
    })

    if (!pField || !pField.id || visited.has(String(pField.id))) break
    visited.add(String(pField.id))
    if (pField.jsonId) visited.add(String(pField.jsonId))

    const val =
      model?.[pField.id] ??
      (pField.jsonId ? model?.[pField.jsonId] : undefined) ??
      (pField.label ? model?.[pField.label] : undefined) ??
      (pField.name ? model?.[pField.name] : undefined)

    // A parent that reads another master (e.g. Plant from the Machine Master
    // while this field reads the Plant User master): its column ids belong to
    // that master, and so do its own parents. The direct parent is already
    // matched by the parent filter (getParentMasterColumn) or an explicit
    // mapping, so the chain stops here.
    const ownMasterId = String(getMasterFormInfo(field).masterFormId || '')
    const parentMasterId = String(getMasterFormInfo(pField).masterFormId || '')
    if (ownMasterId && parentMasterId && parentMasterId !== ownMasterId) break

    const masterCol =
      getMasterFormInfo(pField).masterFormColumn ||
      pField.settings?.specific?.masterFormColumn ||
      cleanStr(pField.label) ||
      pField.label ||
      pField.id

    // A parent with no master column of its own (its id is the only name left)
    // or one the explicit mappings already cover has no column to match on.
    const isMappedExplicitly =
      mappedFormFields.has(String(pField.id)) ||
      (pField.jsonId && mappedFormFields.has(String(pField.jsonId)))
    const hasNoMasterColumn = String(masterCol) === String(pField.id)

    if (
      !isMappedExplicitly &&
      !hasNoMasterColumn &&
      masterCol &&
      val !== undefined &&
      val !== null &&
      String(val).trim() !== ''
    ) {
      const colStr = String(masterCol).trim()
      const colLower = colStr.toLowerCase()
      const colClean = cleanStr(colStr).toLowerCase()
      const alreadyInExplicit = explicit.some(
        (c: { masterColumn: string; value?: any }) => {
          const mcLower = c.masterColumn.trim().toLowerCase()
          return (
            mcLower === colLower ||
            cleanStr(c.masterColumn).toLowerCase() === colClean
          )
        },
      )
      const alreadyInChained = chained.some((c) => {
        const mcLower = c.masterColumn.trim().toLowerCase()
        return (
          mcLower === colLower ||
          cleanStr(c.masterColumn).toLowerCase() === colClean
        )
      })
      if (!alreadyInExplicit && !alreadyInChained) {
        chained.push({ masterColumn: colStr, value: val })
      }
    }

    curr = pField
  }

  console.log('[buildMasterConditions] for field:', field.label || field.id, {
    chained,
    explicit,
    result: [...explicit, ...chained],
  })

  return [...explicit, ...chained]
}

// Master column types whose cells hold several values (split into options).
const MULTI_VALUE_MASTER_TYPES = new Set([
  'CHECKBOX',
  'MULTI_SELECT',
  'MULTIPLE_CHOICE',
  'USERS',
])

export const fetchMasterFormColumnOptions = async (
  masterFormId: string,
  masterFormColumn?: string,
  parentValue?: any,
  parentMasterColumn?: string,
  showAllData?: boolean,
  conditions?: Array<{ masterColumn: string; value: any }>,
): Promise<FieldOption[]> => {
  if (!masterFormId) return []
  // Only multi-value master columns hold several values in one cell. Text
  // like "NN, INC & SUBSIDIARIES" must stay one option, not split at commas.
  let masterColumnIsMulti = false
  const splitMasterValue = (value: string): string[] =>
    masterColumnIsMulti ? splitStoredSelectValues(value) : [value]

  try {
    let formFields: any[] = []
    let matchedField: any = undefined
    let columnKeyOrLabel = masterFormColumn || ''

    // 1. Fetch Form Definition for Master Form to extract column schema and configured customOptions
    const formDefRes = await cachedMasterCall('def', masterFormId, () =>
      formApi.getFormDataById(masterFormId),
    )
    console.log('[fetchMasterFormColumnOptions] Master Form Def Response:', {
      formDefRes,
      masterFormColumn,
      masterFormId,
    })
    if (formDefRes.data) {
      let fJson = formDefRes.data.formJson || formDefRes.data._json
      if (typeof fJson === 'string') {
        try {
          fJson = JSON.parse(fJson)
        } catch {
          // ignore
        }
      }
      if (fJson?.panels) {
        formFields = fJson.panels.flatMap((p: any) => p.fields || [])
      }
    }

    if (!columnKeyOrLabel && formFields.length > 0) {
      columnKeyOrLabel = formFields[0].id || formFields[0].label || ''
    }

    const candidateKeys = new Set<string>()
    if (columnKeyOrLabel) {
      candidateKeys.add(columnKeyOrLabel)
      candidateKeys.add(columnKeyOrLabel.trim())
      candidateKeys.add(columnKeyOrLabel.trim().toLowerCase())
    }

    matchedField = formFields.find(
      (f: any) =>
        f.id === columnKeyOrLabel ||
        f.id?.trim() === columnKeyOrLabel?.trim() ||
        f.label?.trim().toLowerCase() ===
          columnKeyOrLabel?.trim().toLowerCase() ||
        f.name?.trim().toLowerCase() === columnKeyOrLabel?.trim().toLowerCase(),
    )
    masterColumnIsMulti = MULTI_VALUE_MASTER_TYPES.has(
      String(matchedField?.type || '').toUpperCase(),
    )

    if (matchedField) {
      if (matchedField.id) {
        candidateKeys.add(matchedField.id)
        candidateKeys.add(matchedField.id.trim())
        candidateKeys.add(matchedField.id.trim().toLowerCase())
      }
      if (matchedField.label) {
        candidateKeys.add(matchedField.label)
        candidateKeys.add(matchedField.label.trim())
        candidateKeys.add(matchedField.label.trim().toLowerCase())
      }
      if (matchedField.name) {
        candidateKeys.add(matchedField.name)
        candidateKeys.add(matchedField.name.trim())
        candidateKeys.add(matchedField.name.trim().toLowerCase())
      }
    }

    const cleanStr = (s?: string) =>
      s ? String(s).replace(/\*/g, ' ').replace(/\s+/g, ' ').trim() : ''

    // Prepare parent column candidate keys if parent filtering is active
    const parentCandidateKeys = new Set<string>()
    let parentColumnResolved = false
    // Parent's column name as the master form labels it, for the by-column API
    let parentColumnName = parentMasterColumn?.trim() || ''
    if (parentMasterColumn) {
      parentCandidateKeys.add(parentMasterColumn)
      parentCandidateKeys.add(parentMasterColumn.trim())
      parentCandidateKeys.add(parentMasterColumn.trim().toLowerCase())
      const pClean = cleanStr(parentMasterColumn).toLowerCase()
      if (pClean) parentCandidateKeys.add(pClean)

      const matchedParentField = formFields.find(
        (f: any) =>
          f.id === parentMasterColumn ||
          f.id?.trim() === parentMasterColumn?.trim() ||
          f.label?.trim().toLowerCase() ===
            parentMasterColumn?.trim().toLowerCase() ||
          f.name?.trim().toLowerCase() ===
            parentMasterColumn?.trim().toLowerCase() ||
          cleanStr(f.label).toLowerCase() === pClean ||
          cleanStr(f.name).toLowerCase() === pClean,
      )
      if (matchedParentField) {
        parentColumnResolved = true
        parentColumnName =
          String(matchedParentField.label || '').trim() || parentColumnName
        if (matchedParentField.id) {
          parentCandidateKeys.add(matchedParentField.id)
          parentCandidateKeys.add(matchedParentField.id.trim())
          parentCandidateKeys.add(matchedParentField.id.trim().toLowerCase())
        }
        if (matchedParentField.label) {
          parentCandidateKeys.add(matchedParentField.label)
          parentCandidateKeys.add(matchedParentField.label.trim())
          parentCandidateKeys.add(matchedParentField.label.trim().toLowerCase())
          const lClean = cleanStr(matchedParentField.label).toLowerCase()
          if (lClean) parentCandidateKeys.add(lClean)
        }
        if (matchedParentField.name) {
          parentCandidateKeys.add(matchedParentField.name)
          parentCandidateKeys.add(matchedParentField.name.trim())
          parentCandidateKeys.add(matchedParentField.name.trim().toLowerCase())
          const nClean = cleanStr(matchedParentField.name).toLowerCase()
          if (nClean) parentCandidateKeys.add(nClean)
        }
      }
    }

    // Explicit "Condition Mappings" and chained ancestors take precedence
    const activeConditions = (conditions || [])
      .filter((c) => c.masterColumn)
      .map((c) => {
        const keys = new Set<string>()
        const addKeys = (s?: string) => {
          if (!s) return
          keys.add(s)
          keys.add(s.trim())
          keys.add(s.trim().toLowerCase())
          const cClean = cleanStr(s).toLowerCase()
          if (cClean) keys.add(cClean)
        }
        addKeys(c.masterColumn)
        const colClean = cleanStr(c.masterColumn).toLowerCase()
        const f = formFields.find(
          (ff: any) =>
            ff.id === c.masterColumn ||
            ff.label?.trim().toLowerCase() ===
              c.masterColumn.trim().toLowerCase() ||
            cleanStr(ff.label).toLowerCase() === colClean,
        )
        addKeys(f?.id)
        addKeys(f?.label)
        addKeys(f?.name)
        const rawValues = extractScalarStrings(c.value)
          .map((s) => s.trim())
          .filter(Boolean)
        return {
          // Master column label, sent as a by-column filter
          columnName: String(f?.label || c.masterColumn).trim(),
          keys,
          rawValues,
          values: new Set(rawValues.map((s) => s.toLowerCase())),
        }
      })
    const hasConditions = activeConditions.length > 0
    const conditionsToApply = activeConditions.filter((c) => c.values.size > 0)

    // A parent that is a plain form field (no column in the master table) can
    // only filter through the explicit condition mappings; matching it as a
    // master column would drop every row.
    const parentCoveredByConditions = hasConditions && !parentColumnResolved
    const hasParentFilter =
      Boolean(parentMasterColumn && String(parentMasterColumn).trim()) &&
      !parentCoveredByConditions
    const targetParentVals = extractScalarStrings(parentValue)
    const targetParentSet = new Set(
      targetParentVals.map((s) => s.trim().toLowerCase()),
    )

    console.log('[MASTERDBG] inputs', {
      candidateKeys: Array.from(candidateKeys),
      conditionKeys: activeConditions.map((c) => ({
        keys: Array.from(c.keys),
        values: Array.from(c.values),
      })),
      conditions,
      masterFormColumn,
      masterFormId,
      parentMasterColumn,
      parentValue,
      showAllData,
    })

    if (hasParentFilter && targetParentSet.size === 0 && !showAllData) {
      console.log('[MASTERDBG] early exit: parent filter set but value empty')
      return []
    }
    if (
      !hasParentFilter &&
      hasConditions &&
      conditionsToApply.length === 0 &&
      !showAllData
    ) {
      console.log('[MASTERDBG] early exit: conditions set but all values empty')
      return []
    }

    const uniqueValues = new Set<string>()

    const parseEntriesData = (data: any): any[] => {
      if (!data) return []
      if (Array.isArray(data)) return data
      if (Array.isArray(data.entries)) return data.entries
      if (Array.isArray(data.content)) return data.content
      if (Array.isArray(data.rows)) return data.rows
      if (Array.isArray(data.items)) return data.items
      if (Array.isArray(data.result)) return data.result
      if (Array.isArray(data.data)) {
        if (
          data.data.length > 0 &&
          data.data[0].value &&
          Array.isArray(data.data[0].value)
        ) {
          return data.data.flatMap((g: any) => g.value || [])
        }
        return data.data
      }
      return []
    }

    // by-column rows are keyed by the physical column name (e.g. "PO_Number"),
    // so also match labels with their spaces as underscores.
    const addUnderscoreKeys = (keys: Set<string>, extra?: string) => {
      if (extra) {
        keys.add(extra)
        keys.add(extra.trim().toLowerCase())
      }
      for (const k of Array.from(keys)) {
        if (/\s/.test(k.trim())) keys.add(k.trim().replace(/\s+/g, '_'))
      }
    }

    // 2. Fetch master entries by column (POST /form/{id}/entry/by-column):
    // the field's own column, filtered by the parent's column = value when
    // it has a parent, e.g. { columnName: 'Expenses', filters:
    // [{ columnName: 'Category', columnValue: 'Travel' }] }.
    let rawEntries: any[] = []
    let byColumnFailed = false
    // The column's distinct values, as by-column returns them in `values`
    // (already filtered by the parent); used as the options directly.
    let serverValues: string[] | null = null
    const collectServerValues = (data: any) => {
      if (!Array.isArray(data?.values)) return
      serverValues = [...(serverValues || []), ...data.values]
    }
    const ownColumnName = String(
      matchedField?.label || columnKeyOrLabel || '',
    ).trim()
    // Condition mappings / chained ancestors become extra filters. A filter
    // holds one value, so a multi-value condition falls back to loading the
    // entries and matching them here.
    const conditionFilters = conditionsToApply.map((c) => ({
      columnName: c.columnName,
      columnValue: c.rawValues[0],
    }))
    if (conditionsToApply.some((c) => c.rawValues.length > 1)) {
      byColumnFailed = true
    }
    const filterKey = (
      filters: { columnName: string; columnValue: string }[],
    ) => filters.map((f) => `${f.columnName}=${f.columnValue}`).join('&')
    if (byColumnFailed) {
      // skip the by-column call
    } else if (
      hasParentFilter &&
      targetParentSet.size > 0 &&
      parentColumnName &&
      ownColumnName
    ) {
      const parentVals = Array.from(
        new Set(targetParentVals.map((s) => s.trim()).filter(Boolean)),
      )
      for (const parentVal of parentVals) {
        const filters = [
          { columnName: parentColumnName, columnValue: parentVal },
          ...conditionFilters,
        ]
        const res = await cachedMasterCall(
          `bycol:${ownColumnName}:${filterKey(filters)}`,
          masterFormId,
          () =>
            formApi.getFormEntriesByColumn(
              masterFormId,
              ownColumnName,
              filters,
            ),
        )
        if (res.error) {
          byColumnFailed = true
          break
        }
        collectServerValues(res.data)
        rawEntries.push(...parseEntriesData(res.data))
        addUnderscoreKeys(candidateKeys, res.data?.resolvedColumn)
      }
    } else if (ownColumnName) {
      const res = await cachedMasterCall(
        `bycol:${ownColumnName}:${filterKey(conditionFilters)}`,
        masterFormId,
        () =>
          formApi.getFormEntriesByColumn(
            masterFormId,
            ownColumnName,
            conditionFilters,
          ),
      )
      if (res.error) {
        byColumnFailed = true
      } else {
        collectServerValues(res.data)
        rawEntries = parseEntriesData(res.data)
        addUnderscoreKeys(candidateKeys, res.data?.resolvedColumn)
      }
    } else {
      byColumnFailed = true
    }

    if (!byColumnFailed && serverValues !== null) {
      for (const raw of serverValues as unknown[]) {
        for (const rawStr of extractScalarStrings(raw)) {
          for (const item of splitMasterValue(rawStr)) {
            const itemStr = item.trim()
            if (itemStr) uniqueValues.add(itemStr)
          }
        }
      }
      return Array.from(uniqueValues).map((v) => ({ id: v, name: v }))
    }

    addUnderscoreKeys(candidateKeys)
    addUnderscoreKeys(parentCandidateKeys)
    activeConditions.forEach((c) => addUnderscoreKeys(c.keys))

    // Fall back to loading every entry if the by-column call is unavailable
    if (byColumnFailed) {
      rawEntries = []
      const entriesRes = await cachedMasterCall('entries', masterFormId, () =>
        formApi.getFormEntries(masterFormId, 1, 10000),
      )
      rawEntries = parseEntriesData(entriesRes.data)
    }

    if (byColumnFailed && rawEntries.length === 0) {
      const searchRes = await cachedMasterCall('search', masterFormId, () =>
        formApi.searchFormEntries(masterFormId, {
          currentPage: 1,
          itemsPerPage: 10000,
        }),
      )
      if (searchRes.data) {
        rawEntries = parseEntriesData(searchRes.data)
      }
    }

    const extractFromDict = (dictionary: any, keys: Set<string>): any => {
      if (!dictionary || typeof dictionary !== 'object') return undefined
      if (!Array.isArray(dictionary)) {
        for (const k of keys) {
          if (
            dictionary[k] !== undefined &&
            dictionary[k] !== null &&
            dictionary[k] !== ''
          ) {
            return dictionary[k]
          }
        }
        const entriesList = Object.entries(dictionary)
        for (const [k, v] of entriesList) {
          if (v !== undefined && v !== null && v !== '') {
            const kNorm = k.trim().toLowerCase()
            if (keys.has(kNorm) || keys.has(k)) {
              return v
            }
          }
        }
      } else {
        for (const item of dictionary) {
          if (item && typeof item === 'object') {
            const itemKey = String(
              item.id ||
                item.name ||
                item.label ||
                item.column ||
                item.key ||
                item.fieldName ||
                item.fieldId ||
                '',
            )
              .trim()
              .toLowerCase()
            if (keys.has(itemKey) && item.value != null && item.value !== '') {
              return item.value
            }
          }
        }
      }
      return undefined
    }

    let dbgPassedConditions = 0
    let dbgPassedParent = 0
    console.log('[MASTERDBG] master entries loaded:', rawEntries.length)

    for (const entry of rawEntries) {
      const dicts = [
        ...normalizeDictList(entry.formData),
        ...normalizeDictList(entry.values),
        ...normalizeDictList(entry.data),
        ...normalizeDictList(entry.fields),
        ...normalizeDictList(entry),
      ]

      if (conditionsToApply.length > 0) {
        const allMatch = conditionsToApply.every((cond) => {
          let entryVal: any = undefined
          for (const dict of dicts) {
            entryVal = extractFromDict(dict, cond.keys)
            if (entryVal !== undefined && entryVal !== null && entryVal !== '')
              break
          }
          return extractScalarStrings(entryVal).some((s) =>
            cond.values.has(s.trim().toLowerCase()),
          )
        })
        if (!allMatch) continue
      }
      dbgPassedConditions++

      if (hasParentFilter && targetParentSet.size > 0) {
        let entryParentVal: any = undefined
        for (const dict of dicts) {
          entryParentVal = extractFromDict(dict, parentCandidateKeys)
          if (
            entryParentVal !== undefined &&
            entryParentVal !== null &&
            entryParentVal !== ''
          ) {
            break
          }
        }

        if (
          entryParentVal === undefined ||
          entryParentVal === null ||
          entryParentVal === ''
        ) {
          continue
        }

        const entryParentStrings = extractScalarStrings(entryParentVal).map(
          (s) => s.trim().toLowerCase(),
        )
        const matchesParent = entryParentStrings.some((s) =>
          targetParentSet.has(s),
        )
        if (!matchesParent) {
          continue
        }
      }
      dbgPassedParent++

      let val: any = undefined
      for (const dict of dicts) {
        val = extractFromDict(dict, candidateKeys)
        if (val !== undefined && val !== null && val !== '') break
      }

      if (val !== undefined && val !== null && val !== '') {
        const extractedStrings = extractScalarStrings(val)
        for (const rawStr of extractedStrings) {
          const splitVals = splitMasterValue(rawStr)
          for (const item of splitVals) {
            const itemStr = item.trim()
            if (itemStr) uniqueValues.add(itemStr)
          }
        }
      }
    }

    console.log('[MASTERDBG] result', {
      entries: rawEntries.length,
      masterFormColumn,
      options: uniqueValues.size,
      passedConditions: dbgPassedConditions,
      passedParent: dbgPassedParent,
      sampleEntryKeys: Object.keys(rawEntries[0] || {}).slice(0, 40),
    })
    const finalOptions = Array.from(uniqueValues).map((v) => ({
      id: v,
      name: v,
    }))
    console.log(
      '[fetchMasterFormColumnOptions] Final extracted options:',
      finalOptions,
    )
    return finalOptions
  } catch (err) {
    console.error('Error fetching master form column options:', err)
    return []
  }
}

// Powers a TABLE field's "Use values from a master table" sync
// (settings.specific.fillValueType === 'MASTER' + masterFormTableColumns,
// set in QuestionSettings.tsx's table-level Specific settings): fetches the
// master form's submitted records (same formApi.getFormEntries/
// searchFormEntries pattern as fetchMasterFormColumnOptions above, since
// there's no server-side filter param), keeps only the rows whose
// parentMasterColumnKey matches the current form's parent-field value, and
// maps each matching row into this TABLE's column-id-keyed row shape.
// The field a master-filled table follows (settings.specific.masterFormParentColumn,
// e.g. Purchase Order) and the master column + current value to filter by.
// While that field is empty the table must stay empty, not show every master row.
export const getMasterTableParent = (
  field: any,
  allFields: any[] | undefined,
  formModel: Record<string, any> | undefined,
): { columnKey?: string; value?: any } => {
  const parentFieldId = field?.settings?.specific?.masterFormParentColumn
  if (!parentFieldId) return {}
  const parentField = (allFields || []).find(
    (f: any) => f?.id === parentFieldId,
  )
  return {
    columnKey:
      parentField?.settings?.specific?.masterFormColumn ||
      parentField?.label ||
      parentField?.id ||
      parentFieldId,
    value: formModel?.[parentFieldId],
  }
}

export const fetchMasterTableRows = async (
  masterFormId: string,
  parentMasterColumnKey: string | undefined,
  parentValue: any,
  columnMappings: Array<{ masterColumn: string; tableColumn: string }>,
): Promise<Record<string, any>[]> => {
  if (!masterFormId || columnMappings.length === 0) return []

  try {
    let formFields: any[] = []
    const formDefRes = await cachedMasterCall('def', masterFormId, () =>
      formApi.getFormDataById(masterFormId),
    )
    if (formDefRes.data) {
      let fJson = formDefRes.data.formJson || formDefRes.data._json
      if (typeof fJson === 'string') {
        try {
          fJson = JSON.parse(fJson)
        } catch {
          // ignore
        }
      }
      if (fJson?.panels) {
        formFields = fJson.panels.flatMap((p: any) => p.fields || [])
      }
    }

    const buildCandidateKeys = (keyOrLabel: string): Set<string> => {
      const keys = new Set<string>()
      if (!keyOrLabel) return keys
      keys.add(keyOrLabel)
      keys.add(keyOrLabel.trim())
      keys.add(keyOrLabel.trim().toLowerCase())
      const matched = formFields.find(
        (f: any) =>
          f.id === keyOrLabel ||
          f.id?.trim() === keyOrLabel.trim() ||
          f.label?.trim().toLowerCase() === keyOrLabel.trim().toLowerCase() ||
          f.name?.trim().toLowerCase() === keyOrLabel.trim().toLowerCase(),
      )
      if (matched) {
        for (const v of [matched.id, matched.label, matched.name]) {
          if (v) {
            keys.add(v)
            keys.add(v.trim())
            keys.add(v.trim().toLowerCase())
          }
        }
      }
      return keys
    }

    const hasParentFilter = Boolean(parentMasterColumnKey)
    const parentCandidateKeys = buildCandidateKeys(parentMasterColumnKey || '')
    const targetParentSet = new Set(
      extractScalarStrings(parentValue).map((s) => s.trim().toLowerCase()),
    )
    if (hasParentFilter && targetParentSet.size === 0) return []

    const parseEntriesData = (data: any): any[] => {
      if (!data) return []
      if (Array.isArray(data)) return data
      if (Array.isArray(data.entries)) return data.entries
      if (Array.isArray(data.content)) return data.content
      if (Array.isArray(data.rows)) return data.rows
      if (Array.isArray(data.items)) return data.items
      if (Array.isArray(data.result)) return data.result
      if (Array.isArray(data.data)) {
        if (
          data.data.length > 0 &&
          data.data[0].value &&
          Array.isArray(data.data[0].value)
        ) {
          return data.data.flatMap((g: any) => g.value || [])
        }
        return data.data
      }
      return []
    }

    // Master form label for a column key, as the by-column API expects
    const columnLabelOf = (keyOrLabel: string): string => {
      const key = keyOrLabel.trim()
      const matched = formFields.find(
        (f: any) =>
          f.id === key ||
          f.label?.trim().toLowerCase() === key.toLowerCase() ||
          f.name?.trim().toLowerCase() === key.toLowerCase(),
      )
      return String(matched?.label || key).trim()
    }
    // by-column rows are keyed by the physical column name (e.g. "PO_Number")
    const addUnderscoreKeys = (keys: Set<string>, extra?: string) => {
      if (extra) {
        keys.add(extra)
        keys.add(extra.trim().toLowerCase())
      }
      for (const k of Array.from(keys)) {
        if (/\s/.test(k.trim())) keys.add(k.trim().replace(/\s+/g, '_'))
      }
    }

    // Fetch master entries by column (POST /form/{id}/entry/by-column): the
    // first mapped column, filtered by the parent's column = value when the
    // table has a parent.
    let rawEntries: any[] = []
    let byColumnFailed = false
    let serverValues: string[] | null = null
    const collectServerValues = (data: any) => {
      if (!Array.isArray(data?.values)) return
      serverValues = [...(serverValues || []), ...data.values]
    }
    const firstMapped = columnMappings.find((m) => m.masterColumn)
    const ownColumnName = firstMapped
      ? columnLabelOf(firstMapped.masterColumn)
      : ''
    if (hasParentFilter && ownColumnName) {
      const parentColumnName = columnLabelOf(parentMasterColumnKey || '')
      const parentVals = Array.from(
        new Set(
          extractScalarStrings(parentValue)
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      )
      for (const parentVal of parentVals) {
        const res = await cachedMasterCall(
          `bycol:${ownColumnName}:${parentColumnName}:${parentVal}`,
          masterFormId,
          () =>
            formApi.getFormEntriesByColumn(masterFormId, ownColumnName, [
              { columnName: parentColumnName, columnValue: parentVal },
            ]),
        )
        if (res.error) {
          byColumnFailed = true
          break
        }
        collectServerValues(res.data)
        rawEntries.push(...parseEntriesData(res.data))
      }
    } else {
      if (ownColumnName) {
        const res = await cachedMasterCall(
          `bycol:${ownColumnName}`,
          masterFormId,
          () => formApi.getFormEntriesByColumn(masterFormId, ownColumnName),
        )
        if (res.error) byColumnFailed = true
        else {
          collectServerValues(res.data)
          rawEntries = parseEntriesData(res.data)
        }
      } else {
        byColumnFailed = true
      }
    }
    addUnderscoreKeys(parentCandidateKeys)

    // by-column returns only the requested column's `values` (no entries):
    // enough to fill a table mapped from that one column. With more mapped
    // columns the other cells need whole entries, so load those instead.
    if (!byColumnFailed && rawEntries.length === 0 && serverValues !== null) {
      const mapped = columnMappings.filter(
        (m) => m.masterColumn && m.tableColumn,
      )
      if (mapped.length === 1) {
        const tableColumn = mapped[0].tableColumn
        const seen = new Set<string>()
        const rows: Record<string, any>[] = []
        for (const raw of serverValues as unknown[]) {
          for (const value of extractScalarStrings(raw)) {
            const text = value.trim()
            if (!text || seen.has(text)) continue
            seen.add(text)
            rows.push({ [tableColumn]: text })
          }
        }
        return rows
      }
      // Several mapped columns need whole rows. When the table follows a
      // parent field (e.g. PO), load only that parent value's rows (by-column
      // with a columnValue) instead of every entry; portal visitors can't read
      // every entry anyway.
      byColumnFailed = true
      if (hasParentFilter) {
        const parentColumnName = columnLabelOf(parentMasterColumnKey || '')
        const rows: any[] = []
        let failed = false
        for (const parentVal of Array.from(targetParentSet)) {
          const original =
            extractScalarStrings(parentValue).find(
              (s) => s.trim().toLowerCase() === parentVal,
            ) || parentVal
          const res = await cachedMasterCall(
            `rows:${parentColumnName}:${original}`,
            masterFormId,
            () =>
              formApi.getFormEntriesByColumn(
                masterFormId,
                parentColumnName,
                [],
                undefined,
                original.trim(),
              ),
          )
          if (res.error) {
            failed = true
            break
          }
          rows.push(...parseEntriesData(res.data))
        }
        if (!failed) {
          rawEntries = rows
          byColumnFailed = false
        }
      }
    }

    // Fall back to loading every entry if the by-column call is unavailable
    if (byColumnFailed) {
      const entriesRes = await cachedMasterCall('entries', masterFormId, () =>
        formApi.getFormEntries(masterFormId, 1, 10000),
      )
      rawEntries = parseEntriesData(entriesRes.data)
    }
    if (byColumnFailed && rawEntries.length === 0) {
      const searchRes = await cachedMasterCall('search', masterFormId, () =>
        formApi.searchFormEntries(masterFormId, {
          currentPage: 1,
          itemsPerPage: 10000,
        }),
      )
      if (searchRes.data) rawEntries = parseEntriesData(searchRes.data)
    }

    const extractFromDict = (dictionary: any, keys: Set<string>): any => {
      if (!dictionary || typeof dictionary !== 'object') return undefined
      if (!Array.isArray(dictionary)) {
        for (const k of keys) {
          if (
            dictionary[k] !== undefined &&
            dictionary[k] !== null &&
            dictionary[k] !== ''
          ) {
            return dictionary[k]
          }
        }
        for (const [k, v] of Object.entries(dictionary)) {
          if (v !== undefined && v !== null && v !== '') {
            const kNorm = k.trim().toLowerCase()
            if (keys.has(kNorm) || keys.has(k)) return v
          }
        }
      } else {
        for (const item of dictionary) {
          if (item && typeof item === 'object') {
            const itemKey = String(
              item.id ||
                item.name ||
                item.label ||
                item.column ||
                item.key ||
                item.fieldName ||
                item.fieldId ||
                '',
            )
              .trim()
              .toLowerCase()
            if (keys.has(itemKey) && item.value != null && item.value !== '') {
              return item.value
            }
          }
        }
      }
      return undefined
    }

    const mappingKeySets = columnMappings
      .filter((m) => m.masterColumn && m.tableColumn)
      .map((m) => {
        const keys = buildCandidateKeys(m.masterColumn)
        addUnderscoreKeys(keys)
        return { keys, tableColumn: m.tableColumn }
      })

    const rows: Record<string, any>[] = []
    for (const entry of rawEntries) {
      const dicts = [
        ...normalizeDictList(entry.formData),
        ...normalizeDictList(entry.values),
        ...normalizeDictList(entry.data),
        ...normalizeDictList(entry.fields),
        ...normalizeDictList(entry),
      ]

      if (hasParentFilter) {
        let entryParentVal: any
        for (const dict of dicts) {
          entryParentVal = extractFromDict(dict, parentCandidateKeys)
          if (
            entryParentVal !== undefined &&
            entryParentVal !== null &&
            entryParentVal !== ''
          ) {
            break
          }
        }
        if (
          entryParentVal === undefined ||
          entryParentVal === null ||
          entryParentVal === ''
        ) {
          continue
        }
        const entryParentStrings = extractScalarStrings(entryParentVal).map(
          (s) => s.trim().toLowerCase(),
        )
        if (!entryParentStrings.some((s) => targetParentSet.has(s))) continue
      }

      const row: Record<string, any> = {}
      for (const { keys, tableColumn } of mappingKeySets) {
        let val: any
        for (const dict of dicts) {
          val = extractFromDict(dict, keys)
          if (val !== undefined && val !== null && val !== '') break
        }
        if (val !== undefined && val !== null && val !== '') {
          row[tableColumn] = Array.isArray(val) ? val.join(', ') : val
        }
      }
      if (Object.keys(row).length > 0) rows.push(row)
    }

    return rows
  } catch (err) {
    console.error('Error fetching master table rows:', err)
    return []
  }
}

export const findFieldOption = (
  options: FieldOption[],
  value: unknown,
): FieldOption | null => {
  if (value === undefined || value === null || String(value).trim() === '') {
    return null
  }
  const raw = String(value)
  const lower = raw.toLowerCase()
  return (
    options.find(
      (opt) => String(opt.id) === raw || opt.name.toLowerCase() === lower,
    ) || { id: raw, name: raw }
  )
}

export const withExtraFieldOptions = (
  options: FieldOption[],
  extras: FieldOption[],
): FieldOption[] => {
  const next = [...options]
  for (const extra of extras) {
    const exists = next.some(
      (opt) =>
        String(opt.id) === String(extra.id) ||
        opt.name.toLowerCase() === extra.name.toLowerCase(),
    )
    if (!exists) next.push(extra)
  }
  return next
}

export interface DropdownFacetSource {
  enabled: boolean
  fieldName: string
  repositoryId: string
  repositoryFieldParent?: string
}

export const getDropdownFacetSource = (
  field: any,
  fallbackRepositoryId?: string,
): DropdownFacetSource => {
  const fieldType = resolveRuntimeFieldType(field)
  const isSelect =
    fieldType === 'SINGLE_SELECT' ||
    fieldType === 'MULTI_SELECT' ||
    fieldType === 'SINGLE_CHOICE' ||
    fieldType === 'MULTIPLE_CHOICE'
  const specific = field?.settings?.specific || {}
  const optionsType = String(specific.optionsType || '').toUpperCase()
  const optionsSource = String(
    specific.optionsSource || optionsType,
  ).toUpperCase()
  const isRepo = optionsType === 'REPOSITORY' || optionsSource === 'REPOSITORY'
  const isSyntheticRepoField = String(field?.id || '').startsWith(
    'repo_field__',
  )
  const hasExplicitRepo = Boolean(
    specific.repositoryId && (isRepo || specific.repositoryField),
  )

  const repositoryId = String(
    specific.repositoryId ||
      (isRepo || isSyntheticRepoField ? fallbackRepositoryId : '') ||
      '',
  ).trim()
  const fieldName = String(
    isRepo ? specific.repositoryField || '' : field?.label || '',
  ).trim()
  const repositoryFieldParent = String(
    specific.repositoryFieldParent || specific.masterFormParentColumn || '',
  ).trim()

  return {
    enabled:
      isSelect &&
      (isRepo || isSyntheticRepoField || hasExplicitRepo) &&
      !!repositoryId &&
      !!fieldName,
    fieldName,
    repositoryFieldParent,
    repositoryId,
  }
}

export const getDependentChildFieldIds = (
  parentFieldId: string,
  panelsOrFields: any[],
): string[] => {
  if (!parentFieldId || !panelsOrFields?.length) return []

  let allFields: any[] = []
  if (Array.isArray(panelsOrFields)) {
    if (panelsOrFields.length > 0) {
      if (panelsOrFields[0].fields && Array.isArray(panelsOrFields[0].fields)) {
        allFields = panelsOrFields.flatMap((p: any) => p.fields || [])
      } else {
        allFields = panelsOrFields
      }
    }
  }

  const parentField = allFields.find(
    (f: any) =>
      String(f.id) === String(parentFieldId) ||
      String(f.jsonId || '') === String(parentFieldId),
  )
  if (!parentField) return []

  const parentKeys = new Set<string>()
  if (parentField.id) {
    parentKeys.add(String(parentField.id))
    parentKeys.add(String(parentField.id).trim())
    parentKeys.add(String(parentField.id).trim().toLowerCase())
  }
  if (parentField.jsonId) {
    parentKeys.add(String(parentField.jsonId))
    parentKeys.add(String(parentField.jsonId).trim())
    parentKeys.add(String(parentField.jsonId).trim().toLowerCase())
  }
  if (parentField.label) {
    parentKeys.add(String(parentField.label))
    parentKeys.add(String(parentField.label).trim())
    parentKeys.add(String(parentField.label).trim().toLowerCase())
  }
  const parentMasterCol = parentField.settings?.specific?.masterFormColumn
  if (parentMasterCol) {
    const pMc = Array.isArray(parentMasterCol)
      ? String(parentMasterCol[0] || '').trim()
      : String(parentMasterCol).trim()
    if (pMc) {
      parentKeys.add(pMc)
      parentKeys.add(pMc.toLowerCase())
    }
  }
  const parentRepoField = parentField.settings?.specific?.repositoryField
  if (parentRepoField) {
    const pRf = String(parentRepoField).trim()
    if (pRf) {
      parentKeys.add(pRf)
      parentKeys.add(pRf.toLowerCase())
    }
  }

  const directChildIds: string[] = []

  for (const field of allFields) {
    const fieldId = String(field.id || field.jsonId || '')
    if (fieldId === String(parentFieldId)) continue

    const masterParent = String(
      field.settings?.specific?.masterFormParentColumn || '',
    ).trim()
    const repoParent = String(
      field.settings?.specific?.repositoryFieldParent || '',
    ).trim()
    const explicitParent = String(
      field.settings?.specific?.parentFieldId || '',
    ).trim()
    const currencyParent = String(
      field.settings?.specific?.currencyParentField || '',
    ).trim()
    const predefinedParent = String(
      field.settings?.specific?.predefinedParentColumn || '',
    ).trim()

    const matchesMasterParent =
      masterParent &&
      (parentKeys.has(masterParent) ||
        parentKeys.has(masterParent.toLowerCase()))
    const matchesRepoParent =
      repoParent &&
      (parentKeys.has(repoParent) || parentKeys.has(repoParent.toLowerCase()))
    const matchesExplicitParent =
      explicitParent &&
      (parentKeys.has(explicitParent) ||
        parentKeys.has(explicitParent.toLowerCase()))
    const matchesCurrencyParent =
      currencyParent &&
      (parentKeys.has(currencyParent) ||
        parentKeys.has(currencyParent.toLowerCase()))
    const matchesPredefinedParent =
      predefinedParent &&
      (parentKeys.has(predefinedParent) ||
        parentKeys.has(predefinedParent.toLowerCase()))

    if (
      matchesMasterParent ||
      matchesRepoParent ||
      matchesExplicitParent ||
      matchesCurrencyParent ||
      matchesPredefinedParent
    ) {
      if (fieldId) directChildIds.push(fieldId)
    }
  }

  const allDependentIds = new Set<string>(directChildIds)
  for (const childId of directChildIds) {
    const subChildren = getDependentChildFieldIds(childId, allFields)
    for (const subId of subChildren) {
      allDependentIds.add(subId)
    }
  }

  return Array.from(allDependentIds)
}

const scalarFromSelectItem = (item: unknown): string[] => {
  if (item == null || item === '') return []
  if (Array.isArray(item)) return item.flatMap(scalarFromSelectItem)
  if (typeof item === 'object') {
    const obj = item as { id?: unknown; name?: unknown; value?: unknown }
    const scalar = obj.id ?? obj.value ?? obj.name
    if (scalar == null || scalar === '' || typeof scalar === 'object') return []
    return [String(scalar)]
  }
  const text = String(item).trim()
  if (!text) return []
  if (text.startsWith('[') && text.endsWith(']')) {
    try {
      const parsed = JSON.parse(text)
      if (Array.isArray(parsed)) return parsed.flatMap(scalarFromSelectItem)
    } catch {
      // keep the original token
    }
  }
  return [text]
}

// Multi-select unique values are often stored as one array per row
// (JSON `["A","B"]`, comma/`|` joined, or a real array). Split those into
// individual option labels so the dropdown lists A and B, not the blob.
export const splitStoredSelectValues = (raw: unknown): string[] => {
  if (raw == null || raw === '') return []
  if (Array.isArray(raw)) return raw.flatMap(splitStoredSelectValues)
  if (typeof raw === 'object') return scalarFromSelectItem(raw)

  const text = String(raw).trim()
  if (!text) return []

  if (text.startsWith('[') && text.endsWith(']')) {
    try {
      const parsed = JSON.parse(text)
      if (Array.isArray(parsed)) return parsed.flatMap(splitStoredSelectValues)
    } catch {
      // not JSON — fall through to delimiter split
    }
  }

  if (text.includes('|')) {
    return text
      .split('|')
      .map((part) => part.trim())
      .filter(Boolean)
  }

  if (text.includes(',')) {
    return text
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
  }

  return [text]
}

// Resolve whatever the backend stored for a MULTI_SELECT field into the
// individual option ids/labels the control should show as selected.
// Arrays of primitives/objects stay as one token per item (so "Smith, John"
// is not split). JSON / comma / pipe strings from older rows are expanded.
export const normalizeStoredMultiSelectValue = (raw: unknown): string[] => {
  if (raw == null || raw === '') return []

  if (Array.isArray(raw) || typeof raw === 'object') {
    return scalarFromSelectItem(raw)
  }

  const text = String(raw).trim()
  if (!text) return []

  if (text.startsWith('[') && text.endsWith(']')) {
    try {
      const parsed = JSON.parse(text)
      if (Array.isArray(parsed)) return scalarFromSelectItem(parsed)
    } catch {
      // fall through to delimiter split
    }
  }

  if (text.includes('|')) {
    return text
      .split('|')
      .map((part) => part.trim())
      .filter(Boolean)
  }

  if (text.includes(',')) {
    return text
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
  }

  return [text]
}

export const facetsToFieldOptions = (
  facets: { value?: unknown }[] | undefined,
  options?: { splitArrayValues?: boolean },
): FieldOption[] => {
  const unique = new Set<string>()
  for (const facet of facets || []) {
    const parts = options?.splitArrayValues
      ? splitStoredSelectValues(facet?.value)
      : [String(facet?.value ?? '').trim()].filter(Boolean)
    for (const value of parts) unique.add(value)
  }
  return Array.from(unique).map((value) => ({ id: value, name: value }))
}

export const selectOptionStoredValue = (
  opt: { id?: string | number; name?: string; value?: string },
  knownOptions: FieldOption[],
): string => {
  const known = knownOptions.find((item) => String(item.id) === String(opt.id))
  if (known) return String(known.id)
  return String(opt.value || opt.name || opt.id)
}

/**
 * After a dependent select's options reload for a new parent value, drops the
 * picks that are no longer offered. Returns `undefined` when nothing changes.
 */
export const pruneStaleSelectValue = (
  value: unknown,
  options: Array<{ id?: string | number; name?: string; value?: string }>,
  isMulti: boolean,
): string | string[] | undefined => {
  const offered = new Set<string>()
  for (const o of options) {
    for (const v of [o.id, o.name, o.value]) {
      if (v !== undefined && v !== null && v !== '') offered.add(String(v))
    }
  }
  if (isMulti) {
    const list = normalizeStoredMultiSelectValue(value)
    const kept = list.filter((v) => offered.has(String(v)))
    return kept.length === list.length ? undefined : kept
  }
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value === 'object') return undefined
  return offered.has(String(value)) ? undefined : ''
}

// Every field the panels/fields loop should skip rendering an input for
// (purely presentational blocks). PARAGRAPH is V5's static text block: it has
// no value, only HTML in settings.specific.textContent.
export const PRESENTATIONAL_TYPES = new Set([
  'HEADING',
  'LABEL',
  'DIVIDER',
  'PARAGRAPH',
])

// True when a section's visible fields include anything other than dividers.
// A section left with only dividers (everything else hidden) has nothing to
// show and should not be rendered.
export const hasNonDividerField = (visibleFields: any[]): boolean =>
  (visibleFields || []).some(
    (field) => resolveRuntimeFieldType(field) !== 'DIVIDER',
  )

// Field types this MVP renderer knows how to map to an existing base input.
// Anything outside this set falls back to a "not yet supported" placeholder
// rather than silently dropping the field.
export const SUPPORTED_TYPES = new Set([
  'SHORT_TEXT',
  'EMAIL',
  'URL',
  'PHONE_NUMBER',
  'FULL_NAME',
  'PASSWORD',
  'LONG_TEXT',
  'TEXT_BUILDER',
  'NUMBER',
  'CURRENCY_AMOUNT',
  'COUNTER',
  'CALCULATED',
  'DATE',
  'TIME',
  'DATE_TIME',
  'SINGLE_SELECT',
  'SINGLE_CHOICE',
  'MULTI_SELECT',
  'MULTIPLE_CHOICE',
  'FILE_UPLOAD',
  'IMAGE_UPLOAD',
  'YES_NO_TOGGLE',
  'CONSENT',
  'TABLE',
  'DYNAMIC_TABLE',
  'HEADING',
  'LABEL',
  'DIVIDER',
  'PARAGRAPH',
])

export const getFileExtension = (fileName: string): string => {
  const parts = (fileName || '').split('.')
  return parts.length > 1 ? (parts.pop() || '').toLowerCase() : ''
}

// OCR hints for uploadAndIndex.uploadForOcr/uploadWithOcr's `fields` param —
// "Name,TYPE" per the integration guide's format. Built from the
// REPOSITORY's own field definitions (not the form's), since the
// repository is the source of truth for what's mandatory — the form's
// fields don't carry that flag.
export const buildRepoFieldHints = (
  repositoryFields: { dataType?: string; name?: string }[],
): string[] =>
  (repositoryFields || [])
    .filter((f) => f?.name)
    .map((f) => `${f.name},${f.dataType || 'SHORT_TEXT'}`)

const hintFieldName = (hint: string): string =>
  (hint.split(',')[0] || '').trim()

// Form labels and folder/OCR names must match case-insensitively. Strip
// asterisks and extra whitespace so "Customer *" still matches "Customer".
const normalizeName = (s: string) =>
  s.replace(/\*/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase()

// FILE_UPLOAD "Auto-fill from Document" targets, same "Name,TYPE" shape as
// repository OCR hints so uploadForOcr can extract both in one pass.
export const buildFormFieldOcrHints = (
  panels: any[],
  assignedFieldIds: string[] | undefined,
): string[] => {
  if (!assignedFieldIds?.length) return []
  const idSet = new Set(assignedFieldIds.map(String))
  const hints: string[] = []
  for (const panel of panels || []) {
    for (const field of panel.fields || []) {
      if (!idSet.has(String(field.id)) || !field.label) continue
      hints.push(`${field.label},${field.type || 'SHORT_TEXT'}`)
    }
  }
  return hints
}

// Union of repository + auto-fill form hints. Same field name (case
// insensitive) is kept once — repository entry wins when both exist.
export const mergeOcrFieldHints = (
  ...hintLists: Array<string[] | undefined>
): string[] => {
  const byName = new Map<string, string>()
  for (const list of hintLists) {
    for (const hint of list || []) {
      const name = hintFieldName(hint)
      if (!name) continue
      const key = normalizeName(name)
      if (!byName.has(key)) byName.set(key, hint)
    }
  }
  return [...byName.values()]
}

export const buildMergedOcrFieldHints = (
  repoHints: string[] | undefined,
  panels: any[],
  uploadField: any,
): string[] =>
  mergeOcrFieldHints(
    repoHints,
    buildFormFieldOcrHints(
      panels,
      uploadField?.settings?.validation?.assignOtherControls,
    ),
  )

const ocrItemName = (raw?: string): string => {
  if (!raw) return ''
  const trimmed = raw.trim()
  const comma = trimmed.indexOf(',')
  if (comma <= 0) return trimmed
  return trimmed.slice(0, comma).trim()
}

// The TYPE half of an OCR "Name,TYPE" item name, e.g. "DATE".
const ocrItemType = (raw?: string): string => {
  const comma = (raw || '').indexOf(',')
  return comma > 0
    ? raw!
        .slice(comma + 1)
        .trim()
        .toUpperCase()
    : ''
}

const OCR_DATE_TYPES = new Set(['DATE', 'DATE_TIME'])

// Finds the form field whose label matches a repository field's name (same
// convention the OCR mapping relies on: forms built off a repository use
// the repository's field names as their labels).
export const findFormFieldIdByName = (
  panels: any[],
  name: string,
): string | undefined => {
  const target = normalizeName(name)
  if (!target) return undefined
  for (const panel of panels || []) {
    for (const field of panel.fields || []) {
      const candidates = [field.label, field.name, field.title]
      if (
        !candidates.some((label) => label && normalizeName(label) === target)
      ) {
        continue
      }
      return field.id || field.jsonId
    }
  }
  return undefined
}

export const findFormFieldById = (panels: any[], id: string): any =>
  (panels || [])
    .flatMap((panel: any) => panel.fields || [])
    .find((field: any) => field.id === id)

// Repository fields with no matching form field still need a slot in
// formModel (to render an input and to validate/submit them) — this prefix
// marks that slot as synthetic rather than a real form-builder field id, so
// buildStartWorkflowPayload knows to fold it back into `formData` by name
// instead of by (nonexistent) jsonId.
export const SYNTHETIC_FIELD_PREFIX = '__repo__'

export const syntheticFieldId = (name: string): string =>
  `${SYNTHETIC_FIELD_PREFIX}${name}`

export interface RepoFieldDescriptor {
  fieldId: string
  repoField: {
    dataType?: string
    isMandatory?: boolean
    level?: number
    name?: string
    sqlColumnName?: string
  }
  matchedFieldId?: string
  matchedFieldType?: string
}

// One entry per repository field, ALWAYS keyed by its own repo-native id
// (fieldId) — the repository, not the form, is what drives this list.
// matchedFieldId (the real form field sharing this repo field's name, if
// any) is kept only so callers can mirror values into it and hide it from
// the plain form renderer — see getRepoFieldValue below for how an
// already-filled form field's value carries over.
// Order matches folder indexing: mandatory first, then folder `level`.
export const buildRepoFieldDescriptors = (
  repositoryFields: {
    dataType?: string
    isMandatory?: boolean
    level?: number
    name?: string
    sqlColumnName?: string
  }[],
  panels: any[],
): RepoFieldDescriptor[] =>
  sortIndexingFields(
    (repositoryFields || []).filter((f) => f?.name && f.dataType !== 'TABLE'),
  ).map((repoField) => {
    const matchedFieldId = findFormFieldIdByName(panels, repoField.name!)
    return {
      fieldId: syntheticFieldId(repoField.name!),
      matchedFieldId,
      matchedFieldType: matchedFieldId
        ? findFormFieldById(panels, matchedFieldId)?.type
        : undefined,
      repoField,
    }
  })

const REQUEST_NUMBER_NAMES = new Set([
  'requestno',
  'requestnumber',
  'requestnum',
  'reqno',
  'reqnumber',
])

// "Request Number", "Request No.", "Request No", "RequestNo" ... — the system
// assigns the request number, so it is never asked for on the new-request
// page. Compared case- and punctuation-insensitively.
export const isRequestNumberFieldName = (name?: string): boolean =>
  REQUEST_NUMBER_NAMES.has((name || '').toLowerCase().replace(/[^a-z0-9]/g, ''))

// Repo field descriptors with the request-number field no longer mandatory
// (new-request / workflow upload screens only).
export const withoutRequestNumberMandatory = (
  descriptors: RepoFieldDescriptor[],
): RepoFieldDescriptor[] =>
  descriptors.map((d) =>
    d.repoField.isMandatory && isRequestNumberFieldName(d.repoField.name)
      ? { ...d, repoField: { ...d.repoField, isMandatory: false } }
      : d,
  )

// A repo field's current value: its own slot if set, else whatever the
// matching form field already holds (e.g. typed before any file was
// uploaded, back when the plain form was the only thing on screen).
export const getRepoFieldValue = (
  descriptor: Pick<RepoFieldDescriptor, 'fieldId' | 'matchedFieldId'>,
  formModel: Record<string, any>,
): any => {
  const own = formModel[descriptor.fieldId]
  if (!isValueEmpty(own)) return own
  return descriptor.matchedFieldId
    ? formModel[descriptor.matchedFieldId]
    : undefined
}

// Repo dataTypes whose FieldRenderer counterpart needs an options list
// (settings.specific.options/customOptions) that a repository field simply
// doesn't carry — e.g. DocumentType/ApprovalStatus are SINGLE_SELECT on the
// repository side, but rendering that as-is produces an empty, unusable
// dropdown. Render these as plain text input instead.
const NO_OPTIONS_DATA_TYPES = new Set([
  'SINGLE_SELECT',
  'SINGLE_CHOICE',
  'MULTI_SELECT',
  'MULTIPLE_CHOICE',
])

// Builds a minimal field object for a repository field, used to render it
// through FieldRenderer per the repository's OWN definition (type/mandatory)
// rather than whatever the form's own field config happens to say — the
// repository is the source of truth here, not the form.
export const buildSyntheticField = (repoField: {
  dataType?: string
  isMandatory?: boolean
  name?: string
}): any => {
  const dataType = repoField.dataType
  const type =
    SUPPORTED_TYPES.has(dataType || '') &&
    !NO_OPTIONS_DATA_TYPES.has(dataType || '')
      ? dataType
      : dataType === 'BOOLEAN'
        ? 'YES_NO_TOGGLE'
        : 'SHORT_TEXT'
  return {
    id: syntheticFieldId(repoField.name || ''),
    label: repoField.name,
    type,
    settings: {
      general: {},
      validation: {
        fieldRule: repoField.isMandatory ? 'REQUIRED' : 'OPTIONAL',
      },
    },
  }
}

const isValueEmpty = (value: any): boolean =>
  value === undefined ||
  value === null ||
  (typeof value === 'string' && value.trim() === '')

// Seeds empty Filename / File Name / Document Name repo fields from the
// uploaded file (extension stripped), same as folder indexing.
export const applyFilenamePreFillToFormModel = (
  formModel: Record<string, any>,
  descriptors: RepoFieldDescriptor[],
  fileName?: string,
): Record<string, any> => {
  const cleanFileName = getFileNameWithoutExtension(fileName || '')
  if (!cleanFileName) return formModel

  const next = { ...formModel }
  let changed = false
  for (const descriptor of descriptors) {
    if (
      !isFilenameField({
        name: descriptor.repoField.name || '',
        sqlColumnName: descriptor.repoField.sqlColumnName || '',
      })
    ) {
      continue
    }
    const current = String(getRepoFieldValue(descriptor, next) ?? '').trim()
    if (current === cleanFileName) continue
    next[descriptor.fieldId] = cleanFileName
    if (descriptor.matchedFieldId) {
      next[descriptor.matchedFieldId] = cleanFileName
    }
    changed = true
  }
  return changed ? next : formModel
}

// Fills empty Year / Month repository fields with today's year and month
// (see getDateFieldDefault), mirrored onto the matching form field.
export const applyDateFieldDefaultsToFormModel = (
  formModel: Record<string, any>,
  descriptors: RepoFieldDescriptor[],
): Record<string, any> => {
  let next = formModel
  for (const descriptor of descriptors) {
    if (!isValueEmpty(getRepoFieldValue(descriptor, next))) continue
    const value = getDateFieldDefault(descriptor.repoField)
    if (!value) continue
    if (next === formModel) next = { ...formModel }
    next[descriptor.fieldId] = value
    if (descriptor.matchedFieldId) next[descriptor.matchedFieldId] = value
  }
  return next
}

export const stringifyFieldValue = (value: any): string => {
  if (isValueEmpty(value)) return ''
  return formatRuntimeFieldDisplayValue(value)
}

export interface MissingMandatoryField {
  id: string
  label: string
}

// Evaluates non-readonly, non-hidden mandatory fields across repository fields and form panels.
export const getMissingMandatoryFieldsList = (
  descriptors: RepoFieldDescriptor[],
  panelsOrFormModel: any[] | Record<string, any>,
  formModelArg?: Record<string, any>,
  options?: {
    formRules?: any[]
    hasUploadedFile?: boolean
    // Only the repository (folder) fields — skips the form's own mandatory
    // fields. Used by the Upload step, which only indexes the file.
    repoOnly?: boolean
  },
): MissingMandatoryField[] => {
  let panels: any[] = []
  let formModel: Record<string, any> = {}

  if (Array.isArray(panelsOrFormModel)) {
    panels = panelsOrFormModel
    formModel = formModelArg || {}
  } else {
    formModel = panelsOrFormModel || {}
  }

  const missing: MissingMandatoryField[] = []
  const processedIds = new Set<string>()
  const computedStates = evaluateFormRules(
    panels,
    formModel,
    options?.formRules,
  )

  // 1. Process repository fields (unmatched repo fields are only required when indexing an uploaded file)
  for (const descriptor of descriptors || []) {
    if (!descriptor.repoField?.isMandatory) continue
    if (!descriptor.matchedFieldId && !options?.hasUploadedFile) continue

    let isReadOnly = false
    let isHidden = false
    let matchedField: any = null

    if (descriptor.matchedFieldId) {
      matchedField = findFormFieldById(panels, descriptor.matchedFieldId)
      if (matchedField) {
        const dynamicState = computedStates[matchedField.id]
        isReadOnly = dynamicState
          ? dynamicState.disabled
          : isFieldReadOnly(matchedField)
        isHidden = dynamicState
          ? !dynamicState.visible
          : isFieldHidden(matchedField)
      }
    }

    // Read-only or hidden mandatory fields must not block submission
    if (isReadOnly || isHidden) continue

    const value = getRepoFieldValue(descriptor, formModel)
    const filled = matchedField
      ? isFieldFilled(matchedField, value)
      : !isValueEmpty(value)

    if (!filled) {
      const label = descriptor.repoField.name || 'Required Field'
      missing.push({ id: descriptor.fieldId, label })
      processedIds.add(descriptor.fieldId)
      if (descriptor.matchedFieldId) {
        missing.push({ id: descriptor.matchedFieldId, label })
        processedIds.add(descriptor.matchedFieldId)
      }
    }
  }

  if (options?.repoOnly) return missing

  // 2. Process form panel fields
  for (const panel of panels || []) {
    if (panel?.id && computedStates[panel.id]?.visible === false) continue
    for (const field of panel.fields || []) {
      const fieldId = String(field.id || field.jsonId || '')
      if (!fieldId || processedIds.has(fieldId)) continue
      const fieldType = resolveRuntimeFieldType(field)
      if (PRESENTATIONAL_TYPES.has(fieldType)) continue

      const dynamicState = computedStates[field.id]
      const isHidden = dynamicState
        ? !dynamicState.visible
        : isFieldHidden(field)
      const isReadOnly = dynamicState
        ? dynamicState.disabled
        : isFieldReadOnly(field)

      if (isHidden || isReadOnly) continue

      const isReq = dynamicState
        ? dynamicState.required
        : isFieldRequired(field)
      if (isReq) {
        const val =
          formModel[field.id] ??
          (field.jsonId ? formModel[field.jsonId] : undefined)
        if (!isFieldFilled(field, val)) {
          const label = getEffectiveFieldLabel(field, 'Required Field')
          missing.push({ id: fieldId, label })
          processedIds.add(fieldId)
          if (field.id) processedIds.add(String(field.id))
          if (field.jsonId) processedIds.add(String(field.jsonId))
        }
      }
    }
  }

  return missing
}

// Repository and form-mandatory fields that are still empty (excluding read-only and hidden controls).
export const getMissingMandatoryFields = (
  descriptors: RepoFieldDescriptor[],
  panelsOrFormModel: any[] | Record<string, any>,
  formModelArg?: Record<string, any>,
  options?: {
    formRules?: any[]
    hasUploadedFile?: boolean
    repoOnly?: boolean
  },
): string[] => {
  const list = getMissingMandatoryFieldsList(
    descriptors,
    panelsOrFormModel,
    formModelArg,
    options,
  )
  const labels = new Set<string>()
  for (const item of list) {
    labels.add(item.label)
  }
  return Array.from(labels)
}

// Same check as getMissingMandatoryFields, returning a Set of field IDs.
export const getMissingMandatoryFieldIds = (
  descriptors: RepoFieldDescriptor[],
  panelsOrFormModel: any[] | Record<string, any>,
  formModelArg?: Record<string, any>,
  options?: {
    formRules?: any[]
    hasUploadedFile?: boolean
    repoOnly?: boolean
  },
): Set<string> => {
  const list = getMissingMandatoryFieldsList(
    descriptors,
    panelsOrFormModel,
    formModelArg,
    options,
  )
  const set = new Set<string>()
  for (const item of list) {
    set.add(item.id)
  }
  return set
}

// uploadForOcr's `ocrJson` is a stringified blob of shape
// `{ ocrResult: [...], ocrText: string, tokens: {...} }` — uploadWithOcr's
// own `ocrText` field wants just the plain-text piece out of it.
export const extractOcrText = (
  ocrJson: string | undefined,
): string | undefined => {
  if (!ocrJson) return undefined
  try {
    const parsed = JSON.parse(ocrJson)
    return typeof parsed?.ocrText === 'string' ? parsed.ocrText : undefined
  } catch {
    return undefined
  }
}

// Builds uploadWithOcr's `metadata` param: one entry per REPOSITORY field
// (not just the ones currently filled), keyed by the repository's own field
// name, valued from whatever the matching form field currently holds — the
// backend wants the full field set every time, empty string for anything
// not yet filled. "DocumentType" has no form counterpart on most forms, so
// it falls back to the uploaded file's extension (e.g. "Pdf") when empty.
export const buildRepoMetadata = (
  repositoryFields: {
    dataType?: string
    isMandatory?: boolean
    name?: string
  }[],
  panels: any[],
  formModel: Record<string, any>,
  fileName?: string,
): Record<string, string> => {
  const metadata: Record<string, string> = {}
  for (const descriptor of buildRepoFieldDescriptors(
    repositoryFields,
    panels,
  )) {
    const name = descriptor.repoField.name!
    const value = stringifyFieldValue(getRepoFieldValue(descriptor, formModel))

    if (!value && normalizeName(name) === 'documenttype' && fileName) {
      const ext = getFileExtension(fileName)
      metadata[name] = ext ? ext.charAt(0).toUpperCase() + ext.slice(1) : ''
    } else {
      metadata[name] = value
    }
  }
  return metadata
}

// A file uploaded from a table row describes that row, but buildRepoMetadata
// only reads top-level fields. Fills the still-empty entries from the row's
// columns whose name/label matches the repository field name.
export const fillRepoMetadataFromTableRow = (
  metadata: Record<string, string>,
  columns: any[],
  row: Record<string, any> | undefined,
): Record<string, string> => {
  if (!row) return metadata
  const next = { ...metadata }
  for (const col of columns || []) {
    if (!col?.id) continue
    const value = stringifyFieldValue(row[col.id])
    if (!value) continue
    const keys = [col.name, col.label]
      .filter(Boolean)
      .map((k) => normalizeName(String(k)))
    const repoName = Object.keys(next).find(
      (name) => !next[name] && keys.includes(normalizeName(name)),
    )
    if (repoName) next[repoName] = value
  }
  return next
}

// Repository metadata for a file picked in a table row, plus the names of the
// mandatory repository fields that are still empty. Values come from the
// row's matching columns, the form's matching top-level fields, and the file
// name (Filename / DocumentType), the same sources the Upload step uses.
// `extra` holds values the user entered in the repository fields panel; they
// win over the derived ones.
export const getTableRowRepoMetadata = (
  repositoryFields: {
    dataType?: string
    isMandatory?: boolean
    level?: number
    name?: string
    sqlColumnName?: string
  }[],
  panels: any[],
  formModel: Record<string, any>,
  columns: any[],
  row: Record<string, any> | undefined,
  fileName: string,
  extra?: Record<string, string>,
): { metadata: Record<string, string>; missing: string[] } => {
  const descriptors = withoutRequestNumberMandatory(
    buildRepoFieldDescriptors(repositoryFields, panels),
  )
  const metadata = fillRepoMetadataFromTableRow(
    buildRepoMetadata(repositoryFields, panels, formModel, fileName),
    columns,
    row,
  )
  const cleanFileName = getFileNameWithoutExtension(fileName)
  const missing: string[] = []
  for (const descriptor of descriptors) {
    const name = descriptor.repoField.name!
    if (extra?.[name]?.trim()) metadata[name] = extra[name].trim()
    if (!metadata[name]) {
      metadata[name] = getDateFieldDefault(descriptor.repoField)
    }
    if (
      !metadata[name] &&
      cleanFileName &&
      isFilenameField({
        name,
        sqlColumnName: descriptor.repoField.sqlColumnName || '',
      })
    ) {
      metadata[name] = cleanFileName
    }
    if (descriptor.repoField.isMandatory && !metadata[name]) missing.push(name)
  }
  return { metadata, missing }
}

// Maps an uploadForOcr/uploadWithOcr response's `ocrFieldList` (matched by
// field NAME, e.g. "PO Number") into the formModel — always under the
// field's own repo-native id, AND mirrored onto the matching form field's id
// when one exists (same name), so both stay in sync regardless of which one
// downstream code reads. Every ocrFieldList name originates from a
// repo-field hint string (buildRepoFieldHints), so it's always a real
// repository field name.
export const mapOcrFieldsToModel = (
  panels: any[],
  ocrFieldList: { name?: string; value?: string }[] | undefined,
): Record<string, string> => {
  const patch: Record<string, string> = {}
  if (!Array.isArray(ocrFieldList) || ocrFieldList.length === 0) return patch

  for (const item of ocrFieldList) {
    const name = ocrItemName(item?.name)
    if (!name || !item.value) continue
    const matchedFieldId = findFormFieldIdByName(panels, name)
    const matchedField = matchedFieldId
      ? findFormFieldById(panels, matchedFieldId)
      : undefined
    // OCR often returns dates as printed ("15/10/2026") or junk ("Net 30");
    // store them as YYYY-MM-DD, or leave the field empty if unreadable.
    const fieldType =
      ocrItemType(item.name) ||
      (matchedField ? resolveRuntimeFieldType(matchedField) : '')
    const value = OCR_DATE_TYPES.has(fieldType)
      ? normalizeScannedValue(fieldType, item.value)
      : item.value
    if (value === undefined) continue
    patch[syntheticFieldId(name)] = String(value)
    if (matchedFieldId) patch[matchedFieldId] = String(value)
  }

  return patch
}

export const formatFileSize = (bytes?: number): string => {
  if (!bytes || Number.isNaN(bytes)) return ''
  if (bytes === 0) return '0 Bytes'
  const k = 1024
  const sizes = ['Bytes', 'KB', 'MB', 'GB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`
}

// Whether a required field currently has a value worth counting toward a
// panel's "N of M mandatory fields completed" indicator.
export const isFieldFilled = (field: any, value: any): boolean => {
  const fieldType = resolveRuntimeFieldType(field)
  if (PRESENTATIONAL_TYPES.has(fieldType)) return true

  if (fieldType === 'FILE_UPLOAD' || fieldType === 'IMAGE_UPLOAD') {
    return Boolean(value?.fileId || value?.itemId || value?.fileName)
  }
  // Text that isn't a date ("Net 30") shows as an empty date box, so it
  // can't count as filled either.
  if (fieldType === 'DATE' || fieldType === 'DATE_TIME') {
    return parseFlexibleDate(value) !== null
  }
  if (fieldType === 'MULTI_SELECT') {
    return normalizeStoredMultiSelectValue(value).length > 0
  }
  if (fieldType === 'MULTIPLE_CHOICE') {
    const list = Array.isArray(value)
      ? value
      : typeof value === 'string' && value.trim()
        ? value
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : []
    if (list.length === 0) return false
    if (field.settings?.validation?.requiredValidation === 'ALL') {
      const opts = getFieldOptions(field)
      return opts.length > 0 && list.length >= opts.length
    }
    return true
  }
  if (fieldType === 'YES_NO_TOGGLE' || fieldType === 'CONSENT') {
    return value === true || value === 'Yes'
  }
  if (fieldType === 'TABLE' || fieldType === 'DYNAMIC_TABLE') {
    return hasMeaningfulTableRows(
      value,
      field?.settings?.specific?.tableColumns || [],
      getSessionTableUser(),
    )
  }
  if (fieldType === 'MATRIX') {
    if (!value || typeof value !== 'object') return false
    return Object.entries(value).some(
      ([k, v]) =>
        !k.startsWith('_') &&
        v !== undefined &&
        v !== null &&
        (Array.isArray(v) ? v.length > 0 : String(v).trim() !== ''),
    )
  }
  if (fieldType === 'CURRENCY_AMOUNT') {
    const numVal = extractCurrencyNumericValue(value)
    return numVal !== '' && numVal !== null && numVal !== undefined
  }
  if (fieldType === 'PHONE_NUMBER') {
    return extractPhoneInputString(value).trim() !== ''
  }
  return value !== undefined && value !== null && String(value).trim() !== ''
}

// --- Shift windows ("Shift date" default, "Between two other Time fields") ---

const toMinutes = (hhmm: unknown): null | number => {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(hhmm ?? ''))
  return m ? Number(m[1]) * 60 + Number(m[2]) : null
}

/** True when `time` lies in start..end; a range ending before it starts runs overnight. */
export const isTimeInRange = (
  time: unknown,
  start: unknown,
  end: unknown,
): boolean => {
  const t = toMinutes(time)
  const s = toMinutes(start)
  const e = toMinutes(end)
  if (t === null || s === null || e === null) return true
  return s <= e ? t >= s && t <= e : t >= s || t <= e
}

/** The time range a field takes from two other Time fields, or null when not set up / not filled yet. */
export const getTimeRangeFromFields = (
  field: any,
  formModel: Record<string, any> = {},
): { end: string; overnight: boolean; start: string } | null => {
  const v = field?.settings?.validation || {}
  if (v.timeLimitType !== 'FROM_FIELDS') return null
  const start = formModel[v.timeRangeStartFieldId]
  const end = formModel[v.timeRangeEndFieldId]
  const s = toMinutes(start)
  const e = toMinutes(end)
  if (s === null || e === null) return null
  return {
    end: String(end).slice(0, 5),
    overnight: s > e,
    start: String(start).slice(0, 5),
  }
}

const shiftValueText = (value: any): string[] => {
  if (value === null || value === undefined) return []
  if (Array.isArray(value)) return value.flatMap(shiftValueText)
  if (typeof value === 'object')
    return shiftValueText(value.name ?? value.label ?? value.value ?? value.id)
  return String(value)
    .split(',')
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean)
}

/**
 * Shift date setting "Leave empty when": true while the chosen field
 * (`shiftSkipFieldId`) holds one of the values in `shiftSkipValue`
 * (comma-separated, case ignored), e.g. Shift = "Shift 2".
 */
export const isShiftDateSkipped = (
  field: any,
  formModel: Record<string, any> = {},
): boolean => {
  const sp = field?.settings?.specific || {}
  if (!sp.shiftSkipFieldId) return false
  const expected = shiftValueText(sp.shiftSkipValue)
  if (expected.length === 0) return false
  const actual = shiftValueText(formModel[sp.shiftSkipFieldId])
  return actual.some((v) => expected.includes(v))
}

/**
 * "Shift date" default: today, or yesterday while an overnight shift (start
 * after end, e.g. 19:00–07:00) is still in its after-midnight part.
 * Null until both shift times are known.
 */
export const getShiftDate = (
  field: any,
  formModel: Record<string, any> = {},
  now = dayjs(),
): null | string => {
  const sp = field?.settings?.specific || {}
  if (sp.dateDefaultValueType !== 'SHIFT_DATE') return null
  if (isShiftDateSkipped(field, formModel)) return null
  const s = toMinutes(formModel[sp.shiftStartFieldId])
  const e = toMinutes(formModel[sp.shiftEndFieldId])
  if (s === null || e === null) return null
  const n = now.hour() * 60 + now.minute()
  const afterMidnight = s > e && n < e
  return (afterMidnight ? now.subtract(1, 'day') : now).format('YYYY-MM-DD')
}
