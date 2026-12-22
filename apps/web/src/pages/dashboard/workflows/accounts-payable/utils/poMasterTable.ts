import { t } from '@lingui/macro'
import Papa from 'papaparse'
import * as XLSX from 'xlsx'
import type {
  DataTableColumn,
  DataTableColumnType,
  DataTableImportMode,
} from '@/api/v6/dataTables'
import {
  createDataTable,
  getDataTable,
  importUploadedFile,
  listDataTables,
  updateDataTable,
} from '@/api/v6/dataTables'
import { findBestHeaderMatch } from '@/pages/requests/components/request/components/newrequest/poFlow/utils/headerSimilarity'

/*
 * The PO master as a table of Settings > Tables: one row per purchase order, its order lines in a column of type Table.
 * A PO workbook keeps the lines on a second sheet, which the table import cannot join, so the two sheets are joined
 * here into one CSV whose lines cell is a JSON list.
 */

interface FormField {
  label?: string
  type?: string
  settings?: {
    specific?: { tableColumns?: { label?: string; type?: string }[] }
  }
}

const PO_NUMBER = 'PO Number'

const COLUMN_TYPES: Readonly<Record<string, DataTableColumnType>> = {
  DATE: 'DATE',
  LONG_TEXT: 'LONG_TEXT',
  NUMBER: 'NUMBER',
}

const columnOf = (label: string, type?: string): DataTableColumn => ({
  key: '',
  label: label.trim(),
  required: false,
  type: COLUMN_TYPES[type ?? ''] ?? 'TEXT',
})

const isGrid = (type?: string) => type === 'TABLE' || type === 'DYNAMIC_TABLE'

/** The table's columns: the fields of the PO master form the setup would build, the user's own extra fields included. */
export const poTableColumns = (masterFormPayload: {
  panels?: { fields?: FormField[] }[]
}): DataTableColumn[] =>
  (masterFormPayload.panels ?? [])
    .flatMap((panel) => panel.fields ?? [])
    .filter((field) => field.label?.trim())
    .map((field) => {
      const column = columnOf(field.label ?? '', field.type)
      if (!isGrid(field.type)) {
        // Unique: a PO imported again updates its row, and the lines sheet is linked by it.
        const isPoNumber = column.label === PO_NUMBER
        return { ...column, isKey: isPoNumber, required: isPoNumber }
      }
      return {
        ...column,
        columns: withSourceFields(
          (field.settings?.specific?.tableColumns ?? [])
            .filter((c) => c.label?.trim())
            .map((c) => columnOf(c.label ?? '', c.type)),
        ),
        type: 'TABLE',
      }
    })

/** An import fills an inner column from the list field it names: here the column's own label. */
const withSourceFields = (columns: DataTableColumn[]) =>
  columns.map((c) => ({ ...c, sourceField: c.sourceField || c.label }))

/** The table with this name, left by an earlier run of the setup. */
export const findTableByName = async (name: string) =>
  (await listDataTables()).find(
    (x) =>
      x.sourceType === 'MANUAL' &&
      x.name.trim().toLowerCase() === name.trim().toLowerCase(),
  )

export const createPoMasterTable = async (
  name: string,
  columns: DataTableColumn[],
): Promise<string> => {
  const table = await createDataTable({
    access: [],
    columns,
    description: t`Purchase orders that invoices are matched to.`,
    name,
    source: {
      connectorId: null,
      entity: null,
      filePath: null,
      sheetName: null,
      syncIntervalMinutes: 0,
      type: 'MANUAL',
    },
  })
  return table.id
}

type Cell = boolean | Date | null | number | string | undefined
type Sheet = { headers: string[]; rows: Cell[][] }

const sheetOf = (sheet: XLSX.WorkSheet): Sheet => {
  const [headers = [], ...rows] = XLSX.utils.sheet_to_json<Cell[]>(sheet, {
    blankrows: false,
    header: 1,
  })
  return {
    headers: Array.from(headers, (h) => String(h ?? '').trim()),
    rows,
  }
}

const isoDate = (serial: number) => {
  const d = XLSX.SSF.parse_date_code(serial)
  return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`
}

const cellText = (value: Cell, type: DataTableColumnType) => {
  if (value === null || value === undefined) return ''
  // Excel keeps a date as a day number.
  if (type === 'DATE' && typeof value === 'number') return isoDate(value)
  return String(value).replace(/\s+/g, ' ').trim()
}

/** Column label → position in the sheet. Exact names first, so a similar name never takes another column's header. */
const positionsOf = (columns: DataTableColumn[], headers: string[]) => {
  const same = (a: string, b: string) =>
    a.trim().toLowerCase() === b.trim().toLowerCase()
  const positions = new Map<string, number>()
  columns.forEach((c) => {
    const at = headers.findIndex((h) => same(h, c.label))
    if (at >= 0) positions.set(c.label, at)
  })
  columns.forEach((c) => {
    if (positions.has(c.label)) return
    const taken = new Set(positions.values())
    const free = headers.filter((h, i) => h && !taken.has(i))
    const match = findBestHeaderMatch(c.label, free)
    if (match) positions.set(c.label, headers.indexOf(match))
  })
  return positions
}

const PO_NUMBER_COLUMN = columnOf(PO_NUMBER)

/** Order lines by PO number, from every sheet after the first that has a PO number column. */
const linesByPo = (sheets: Sheet[], inner: DataTableColumn[]) => {
  const lines = new Map<string, Record<string, string>[]>()
  sheets.forEach(({ headers, rows }) => {
    const positions = positionsOf([PO_NUMBER_COLUMN, ...inner], headers)
    const poAt = positions.get(PO_NUMBER)
    if (poAt === undefined) return
    rows.forEach((row) => {
      const po = cellText(row[poAt], 'TEXT').toLowerCase()
      const line: Record<string, string> = {}
      inner.forEach((c) => {
        const at = positions.get(c.label)
        const text = at === undefined ? '' : cellText(row[at], c.type)
        if (text) line[c.sourceField || c.label] = text
      })
      if (po && Object.keys(line).length)
        lines.set(po, [...(lines.get(po) ?? []), line])
    })
  })
  return lines
}

/** The workbook as one CSV with the table's column labels as headers. Rows without a PO number are left out. */
export const poWorkbookToCsv = (
  workbook: XLSX.WorkBook,
  columns: DataTableColumn[],
): string => {
  const [orders, ...others] = workbook.SheetNames.map((name) =>
    sheetOf(workbook.Sheets[name]),
  )
  const plain = columns.filter((c) => c.type !== 'TABLE')
  const grid = columns.find((c) => c.type === 'TABLE')
  const positions = positionsOf(plain, orders?.headers ?? [])
  const poColumn = plain.find(
    (c) => c.label.toLowerCase() === PO_NUMBER.toLowerCase(),
  )
  const poAt = poColumn && positions.get(poColumn.label)
  if (!orders || poAt === undefined)
    throw new Error(t`The first sheet needs a PO Number column.`)

  const lines = grid ? linesByPo(others, grid.columns ?? []) : new Map()
  const used = plain.filter((c) => positions.has(c.label))
  const rows = orders.rows
    .filter((row) => cellText(row[poAt], 'TEXT'))
    .map((row) => [
      ...used.map((c) => cellText(row[positions.get(c.label) ?? -1], c.type)),
      ...(grid
        ? [
            JSON.stringify(
              lines.get(cellText(row[poAt], 'TEXT').toLowerCase()) ?? [],
            ),
          ]
        : []),
    ])
  if (!rows.length) throw new Error(t`The file has no purchase orders.`)
  return Papa.unparse([
    [...used.map((c) => c.label), ...(grid ? [grid.label] : [])],
    ...rows,
  ])
}

/** Imports a PO workbook (orders on the first sheet, order lines on the next) into the table. Returns the rows added. */
export const importPoWorkbook = async (
  tableId: string,
  file: File,
  mode: DataTableImportMode,
): Promise<number> => {
  let table = await getDataTable(tableId)
  const hasUnnamedSource = table.columns.some((c) =>
    c.columns?.some((inner) => !inner.sourceField),
  )
  if (hasUnnamedSource) {
    // A table made by hand: without source fields the import would leave its order lines empty.
    table = await updateDataTable(tableId, {
      access: table.access,
      columns: table.columns.map((c) =>
        c.columns ? { ...c, columns: withSourceFields(c.columns) } : c,
      ),
      description: table.description ?? '',
      name: table.name,
      source: table.source,
    })
  }
  const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' })
  const csv = poWorkbookToCsv(workbook, table.columns)
  const headers = Papa.parse<string[]>(csv, { preview: 1 }).data[0] ?? []
  const result = await importUploadedFile(
    tableId,
    {
      file: new File([csv], 'purchase-orders.csv', { type: 'text/csv' }),
      mapping: table.columns
        .filter((c) => headers.includes(c.label))
        .map((c) => ({ columnKey: c.key, sourceField: c.label })),
      mode,
    },
    () => undefined, // waits for a long import to end
  )
  return result.imported
}
