import { t } from '@lingui/core/macro'
import Papa from 'papaparse'
import formApi from '@/api/form/form'
import { requestApi } from '@/api/requests/requests'
import {
  type DataTableColumn,
  deleteDataTable,
  getDataTable,
  importUploadedFile,
} from '@/api/v6/dataTables'
import {
  createPoMasterTable,
  findTableByName,
  poTableColumns,
} from '@/pages/dashboard/workflows/accounts-payable/utils/poMasterTable'
import { parseTableRows } from '@/pages/form-builder/helpers/tableEntryValue'
import { extractScalarStrings } from '@/pages/requests/components/workflow-request/utils/fieldRendering'

/*
 * Copies a PO master form into a table of Settings > Tables: its fields become the columns, its entries the rows, and the
 * order lines a column of type Table. The form and its entries are only read.
 */

export interface MasterField extends InnerField {
  settings?: { specific?: { masterFormId?: unknown; tableColumns?: unknown } }
}

type Entry = Record<string, unknown>

interface InnerField {
  id?: string
  jsonId?: string
  label?: string
  type?: string
}

const PO_NUMBER = 'po number'
const PAGE_SIZE = 2000

/** Fields that hold no text a table can keep. */
const NO_VALUE_TYPES = new Set([
  'DIVIDER',
  'FILE_UPLOAD',
  'HEADING',
  'IMAGE',
  'IMAGE_UPLOAD',
  'LABEL',
  'LOGIN_AUTHENTICATION',
  'PARAGRAPH',
  'PASSWORD',
  'POPUP',
  'SIGNATURE',
  'TABS',
  'TEXT_BUILDER',
])

/** The fields of a form as `GET /form/{id}` returns it (its design as an object or as text). */
export const formFieldsOf = (formPayload: unknown): MasterField[] => {
  const payload = (formPayload ?? {}) as Record<string, unknown>
  let design: unknown = payload.formJson ?? payload
  if (typeof design === 'string') design = JSON.parse(design)
  const { panels, secondaryPanels } = (design ?? {}) as Record<
    string,
    undefined | { fields?: MasterField[] }[]
  >
  return [...(panels ?? []), ...(secondaryPanels ?? [])].flatMap(
    (panel) => panel.fields ?? [],
  )
}

/** Labels of the form's fields, and of their list columns, that take their values from this master form. */
export const fieldsReading = (formPayload: unknown, masterFormId: string) => {
  const reads = (f: MasterField) =>
    String(f.settings?.specific?.masterFormId ?? '').toLowerCase() ===
    masterFormId.toLowerCase()
  return formFieldsOf(formPayload)
    .flatMap((f) => [
      f,
      ...((f.settings?.specific?.tableColumns as MasterField[]) ?? []),
    ])
    .filter(reads)
    .map((f) => f.label ?? '')
}

const valueOf = (row: Entry, field: InnerField): unknown =>
  [field.id, field.jsonId, field.label]
    .filter((key): key is string => !!key)
    .map((key) => row[key])
    .find((v) => v !== undefined && v !== null && v !== '')

const textOf = (value: unknown, type: string) => {
  const text = extractScalarStrings(value).join(', ')
  if (type === 'NUMBER' && /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text))
    return text.replace(/,/g, '')
  if (type === 'DATE') return text.replace(/T00:00:00(\.0+)?Z?$/, '')
  return text
}

const FITS: Readonly<Record<string, RegExp>> = {
  DATE: /^\d{4}-\d{2}-\d{2}$/,
  NUMBER: /^-?\d+(\.\d+)?$/,
}

/** A number or date column with a value that is neither becomes text, so the import never leaves a row out. */
const fitted = (column: DataTableColumn, values: string[]): DataTableColumn => {
  const fits = FITS[column.type]
  return !fits || values.every((v) => !v || fits.test(v))
    ? column
    : { ...column, type: 'TEXT' }
}

/** Two fields may share a label; columns may not. */
const uniqueLabel = (label: string, taken: Set<string>) => {
  let name = label
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${label} (${n})`
  taken.add(name.toLowerCase())
  return name
}

/** The table's columns and a CSV of its rows. Entries without a PO number are left out: nothing can be matched to them. */
export const poEntriesToTable = (fields: MasterField[], entries: Entry[]) => {
  const taken = new Set<string>()
  const pairs = fields
    .filter((f) => f.label?.trim() && !NO_VALUE_TYPES.has(f.type ?? ''))
    .map((field) => {
      const [column] = poTableColumns({
        panels: [{ fields: [field as never] }],
      })
      return {
        // Not Unique: entries already there may share a PO number, and each must be copied.
        column: {
          ...column,
          isKey: false,
          label: uniqueLabel(column.label, taken),
        },
        field,
      }
    })
  const poField = pairs.find((p) => p.column.label.toLowerCase() === PO_NUMBER)
  if (!poField) throw new Error(t`The PO master form has no PO Number field.`)
  const orders = entries.filter((e) =>
    textOf(valueOf(e, poField.field), 'TEXT'),
  )

  const cells = pairs.map(({ column, field }) => {
    if (column.type !== 'TABLE') {
      const values = orders.map((e) => textOf(valueOf(e, field), column.type))
      return { column: fitted(column, values), values }
    }
    const inner = (
      (field.settings?.specific?.tableColumns as InnerField[]) ?? []
    ).filter((c) => c.label?.trim())
    const innerColumns = column.columns ?? []
    const lines = orders.map((e) =>
      parseTableRows(valueOf(e, field)).map((row) =>
        innerColumns.map((c, i) => textOf(valueOf(row, inner[i]), c.type)),
      ),
    )
    return {
      column: {
        ...column,
        columns: innerColumns.map((c, i) =>
          fitted(
            c,
            lines.flatMap((rows) => rows.map((r) => r[i])),
          ),
        ),
      },
      values: lines.map((rows) =>
        JSON.stringify(
          rows
            .map((r) =>
              Object.fromEntries(
                innerColumns
                  .map((c, i) => [c.sourceField || c.label, r[i]])
                  .filter(([, text]) => text),
              ),
            )
            .filter((line) => Object.keys(line).length),
        ),
      ),
    }
  })
  return {
    columns: cells.map((c) => c.column),
    csv: Papa.unparse([
      cells.map((c) => c.column.label),
      ...orders.map((_, row) => cells.map((c) => c.values[row])),
    ]),
    rows: orders.length,
    skipped: entries.length - orders.length,
  }
}

/** Every entry of the form, or an error: a list cut short would lose purchase orders. */
const readAllEntries = async (formId: string): Promise<Entry[]> => {
  const entries = new Map<string, Entry>()
  let total = 0
  for (let page = 1; page === 1 || entries.size < total; page++) {
    const { data, error } = await formApi.getFormEntries(
      formId,
      page,
      PAGE_SIZE,
      true,
    )
    const rows = data?.entries as Entry[] | undefined
    if (error || !rows || (!rows.length && entries.size < total))
      throw new Error(t`Couldn't read the purchase orders of the form.`)
    rows.forEach((row) => entries.set(String(row.item_id), row))
    total = Number(data.meta?.totalItems ?? entries.size)
    if (!rows.length) break
  }
  return [...entries.values()]
}

export interface PoTableCopy {
  name: string
  /** A table with this name and purchase orders was there already, so nothing was copied. */
  reused: boolean
  rows: number
  /** Entries without a PO number. */
  skipped: number
  tableId: string
}

/** Copies a PO master form into a new table, or returns the table an earlier move made. */
export const copyPoFormToTable = async (
  formId: string,
): Promise<PoTableCopy> => {
  const form = await requestApi.getForm(formId)
  const name = String(form?.name || 'PO Master')

  const existing = await findTableByName(name)
  if (existing?.rowCount) {
    const { columns } = await getDataTable(existing.id)
    if (columns.some((c) => c.label.trim().toLowerCase() === PO_NUMBER))
      return {
        name: existing.name,
        reused: true,
        rows: existing.rowCount,
        skipped: 0,
        tableId: existing.id,
      }
  }

  const { columns, csv, rows, skipped } = poEntriesToTable(
    formFieldsOf(form),
    await readAllEntries(formId),
  )
  const tableId = await createPoMasterTable(name, columns)
  if (rows) {
    try {
      const table = await getDataTable(tableId)
      const { imported } = await importUploadedFile(
        tableId,
        {
          file: new File([csv], 'purchase-orders.csv', { type: 'text/csv' }),
          mapping: table.columns.map((c) => ({
            columnKey: c.key,
            sourceField: c.label,
          })),
          mode: 'APPEND',
        },
        () => undefined, // waits for a long import to end
      )
      if (imported !== rows)
        throw new Error(
          t`Only ${imported} of ${rows} purchase orders could be copied, so nothing was changed.`,
        )
    } catch (error) {
      // A half-filled table would look like a finished move next time.
      await deleteDataTable(tableId, true).catch((e) =>
        console.warn('Could not remove the unfinished table:', e),
      )
      throw error
    }
  }
  return { name, reused: false, rows, skipped, tableId }
}
