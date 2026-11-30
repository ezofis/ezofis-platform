import {
  getEffectiveColumnLabel,
  getEffectiveFieldLabel,
  resolveRuntimeFieldType,
} from '@/pages/form-builder/helpers/runtimeFieldAdapter'
import { cleanSheetName } from '@/utils/excelSheetName'

/* eslint-disable @typescript-eslint/no-explicit-any -- form fields and sheet rows are untyped JSON */

const normalize = (value: string) =>
  value.toLowerCase().replace(/[^a-z0-9]/g, '')

export const isTableField = (field: any) => {
  const type = resolveRuntimeFieldType(field)
  return type === 'TABLE' || type === 'DYNAMIC_TABLE'
}

/**
 * The field that links a table sheet's rows to their entry (never a table):
 * the first field in the form's unique columns (`settings.general.uniqueColumns`,
 * field ids; the API rejects duplicates in them), else the first field with
 * "Unique Value Check" turned on.
 */
export const getUniqueKeyField = <T>(
  fields: T[],
  uniqueColumns?: unknown,
): T | undefined => {
  const ids = Array.isArray(uniqueColumns)
    ? uniqueColumns.map((id) => String(id ?? '').trim()).filter(Boolean)
    : []
  for (const id of ids) {
    const field = fields.find(
      (candidate: any) => candidate?.id === id && !isTableField(candidate),
    )
    if (field) return field
  }
  return fields.find(
    (field: any) =>
      !isTableField(field) && field?.settings?.specific?.uniqueCheck === true,
  )
}

/** A key value as text, so 100 and "100 " match. */
export const keyText = (value: unknown) =>
  value === undefined || value === null ? '' : String(value).trim()

/** The table field's columns: id and the label people see. */
export const getTableColumns = (field: any) => {
  const specific = field?.settings?.specific
  const configured = specific?.tableColumns ?? specific?.columns
  if (!Array.isArray(configured)) return []
  return configured
    .filter((col: any) => col?.id)
    .map((col: any) => ({
      id: String(col.id),
      label: getEffectiveColumnLabel(col, String(col.id)),
    }))
}

export interface TableSheetImport<TField = any> {
  /** Sheet header -> table column id. */
  columnMap: Record<string, string>
  field: TField
  /** The sheet's column headers, in sheet order. */
  headers: string[]
  /** The sheet header that holds the unique key. */
  keyHeader: string
  matchedRows: number
  /** Table rows (by column id) for each key found on the main sheet. */
  rowsByKey: Map<string, Record<string, unknown>[]>
  /** The sheet's first data row, for the "Example" column. */
  sampleRow: Record<string, unknown> | undefined
  sheetName: string
  skippedRows: number
}

export interface WorkbookSheet {
  headers: string[]
  name: string
  rows: Record<string, unknown>[]
}

/**
 * The workbook's other sheets that fill table fields. A sheet is used only
 * when its name is a table field's name (cut to Excel's 31 characters), it
 * has the unique key column, and at least one of its rows has a key that is
 * on the main sheet. Rows whose key is not on the main sheet are skipped.
 */
export const matchTableSheets = <TField>({
  columnOverrides = {},
  fields,
  keyField,
  mainKeys,
  sheets,
}: {
  /** Sheet name -> sheet header -> table column id ('' = skip), chosen by the user. */
  columnOverrides?: Record<string, Record<string, string>>
  fields: TField[]
  keyField: TField | undefined
  mainKeys: Set<string>
  sheets: WorkbookSheet[]
}): TableSheetImport<TField>[] => {
  if (!keyField || mainKeys.size === 0) return []
  const keyLabel = normalize(getEffectiveFieldLabel(keyField, ''))
  const tableFields = fields.filter(isTableField)
  const used = new Set<TField>()
  const result: TableSheetImport<TField>[] = []

  for (const sheet of sheets) {
    const sheetName = sheet.name.trim().toLowerCase()
    const field = tableFields.find(
      (candidate) =>
        !used.has(candidate) &&
        cleanSheetName(getEffectiveFieldLabel(candidate, '')).toLowerCase() ===
          sheetName,
    )
    if (!field) continue

    const keyHeader = sheet.headers.find(
      (header) => keyLabel && normalize(header) === keyLabel,
    )
    if (!keyHeader) continue

    const columns = getTableColumns(field)
    const overrides = columnOverrides[sheet.name] ?? {}
    const columnMap: Record<string, string> = {}
    for (const header of sheet.headers) {
      if (header === keyHeader) continue
      if (header in overrides) {
        if (overrides[header]) columnMap[header] = overrides[header]
        continue
      }
      const target = normalize(header)
      const column = columns.find(
        (col) =>
          normalize(col.label) === target || normalize(col.id) === target,
      )
      if (column) columnMap[header] = column.id
    }

    const rowsByKey = new Map<string, Record<string, unknown>[]>()
    let matchedRows = 0
    let skippedRows = 0
    for (const row of sheet.rows) {
      const key = keyText(row[keyHeader])
      if (!key) continue
      if (!mainKeys.has(key)) {
        skippedRows++
        continue
      }
      matchedRows++
      const item: Record<string, unknown> = {}
      for (const [header, columnId] of Object.entries(columnMap)) {
        const value = row[header]
        if (value !== undefined && value !== null && value !== '') {
          item[columnId] = value
        }
      }
      if (Object.keys(item).length === 0) continue
      const list = rowsByKey.get(key) ?? []
      list.push(item)
      rowsByKey.set(key, list)
    }
    if (matchedRows === 0) continue

    used.add(field)
    result.push({
      columnMap,
      field,
      headers: sheet.headers,
      keyHeader,
      matchedRows,
      rowsByKey,
      sampleRow: sheet.rows[0],
      sheetName: sheet.name,
      skippedRows,
    })
  }
  return result
}

/**
 * The workbook's other sheets that have rows but no unique key column: their
 * rows cannot be linked to an entry, so the import warns before it runs.
 */
export const findSheetsMissingKey = <TField>({
  keyField,
  sheets,
}: {
  keyField: TField | undefined
  sheets: WorkbookSheet[]
}): string[] => {
  if (!keyField) return []
  const keyLabel = normalize(getEffectiveFieldLabel(keyField, ''))
  if (!keyLabel) return []
  return sheets
    .filter(
      (sheet) =>
        sheet.rows.length > 0 &&
        !sheet.headers.some((header) => normalize(header) === keyLabel),
    )
    .map((sheet) => sheet.name)
}
