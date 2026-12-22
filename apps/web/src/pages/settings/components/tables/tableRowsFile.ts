import type {
  DataTableColumn,
  DataTableColumnType,
  DataTableRowValue,
} from '@/api/v6/dataTables'
import { innerColumns, toNestedRows } from './tableHelpers'

type Values = Record<string, DataTableRowValue>

const fileColumns = (columns: DataTableColumn[]) =>
  columns.filter((column) => column.type !== 'TABLE')

const headerKey = (text: string) => text.trim().toLowerCase()

const cellValue = (
  type: DataTableColumnType,
  text: string,
): DataTableRowValue => {
  if (type === 'BOOLEAN') return /^(true|yes|y|1|✓)$/i.test(text)
  if (type === 'NUMBER' || type === 'CURRENCY') {
    const number = Number(text.replaceAll(',', ''))
    return Number.isNaN(number) ? text : number
  }
  return text
}

/**
 * Rows of a sheet as rows of the table. The first line holds the column names; columns the table does not have are left
 * out, and lines with nothing in a known column are skipped.
 */
export const rowsFromGrid = (
  grid: string[][],
  columns: DataTableColumn[],
): Values[] => {
  const [headers = [], ...lines] = grid
  const matches = headers.flatMap((header, index) => {
    const column = fileColumns(columns).find((item) =>
      [item.label, item.key].some((n) => headerKey(n) === headerKey(header)),
    )
    return column ? [{ column, index }] : []
  })
  return lines.flatMap((line) => {
    const values: Values = {}
    for (const { column, index } of matches) {
      const text = String(line[index] ?? '').trim()
      if (text) values[column.key] = cellValue(column.type, text)
    }
    return Object.keys(values).length ? [values] : []
  })
}

/** Reads the first sheet of an Excel or CSV file. */
export const readRowsFile = async (
  file: File,
  columns: DataTableColumn[],
): Promise<{ hasLines: boolean; rows: Values[] }> => {
  const XLSX = await import('xlsx')
  // CSV is read as text, so that non-English letters survive.
  const book = /\.csv$/i.test(file.name)
    ? XLSX.read(await file.text(), { raw: true, type: 'string' })
    : XLSX.read(await file.arrayBuffer(), { cellDates: true })
  const grid = XLSX.utils.sheet_to_json<string[]>(
    book.Sheets[book.SheetNames[0]],
    { dateNF: 'yyyy-mm-dd', defval: '', header: 1, raw: false },
  )
  // Lines under the headings: tells an empty file from one whose column names do not match.
  const hasLines = grid
    .slice(1)
    .some((line) => line.some((cell) => String(cell ?? '').trim()))
  return { hasLines, rows: rowsFromGrid(grid, columns) }
}

/** Downloads the rows as an .xlsx whose first line holds the column names, so it can be filled in and imported back. */
export const exportRowsFile = async (
  columns: DataTableColumn[],
  rows: Values[],
  name: string,
) => {
  const XLSX = await import('xlsx')
  const shown = fileColumns(columns)
  const sheet = XLSX.utils.aoa_to_sheet([
    shown.map((column) => column.label),
    ...rows.map((row) => shown.map((column) => row[column.key] ?? '')),
  ])
  sheet['!cols'] = shown.map((column) => ({
    wch: Math.max(column.label.length + 4, 14),
  }))
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, sheet, 'Data')
  const fileName = name.replaceAll(/[\\/:*?"<>|]/g, ' ').trim() || 'rows'
  XLSX.writeFile(book, `${fileName}.xlsx`)
}

export type ImportMode = 'APPEND' | 'REPLACE' | 'UPDATE'

/**
 * The rows after an import. UPDATE: a line whose match column holds the same value (case aside) takes the file's values,
 * the others are added. A line of the file with no value there is always added.
 */
export const mergeRows = <Row extends { values: Values }>(
  current: Row[],
  imported: Values[],
  mode: ImportMode,
  matchKey: string,
  newRow: (values: Values) => Row,
): Row[] => {
  if (mode === 'REPLACE') return imported.map(newRow)
  if (mode === 'APPEND') return [...current, ...imported.map(newRow)]
  const valueOf = (values: Values) => headerKey(String(values[matchKey] ?? ''))
  const rows = [...current]
  for (const values of imported) {
    const value = valueOf(values)
    const at = value
      ? rows.findIndex((row) => valueOf(row.values) === value)
      : -1
    if (at < 0) rows.push(newRow(values))
    else rows[at] = { ...rows[at], values: { ...rows[at].values, ...values } }
  }
  return rows
}

/**
 * One sheet per table column, for the export: every line of every record, led by the record's key column so each line
 * can be traced back.
 */
export const tableSheets = <Record>(
  columns: DataTableColumn[],
  records: Record[],
  valueOf: (record: Record, key: string) => unknown,
  countLabel: (count: number) => string,
) => {
  const plain = fileColumns(columns)
  const owner = plain.find((column) => column.isKey) ?? plain[0]
  return columns
    .filter((column) => column.type === 'TABLE')
    .map((column) => {
      const lines = records.map(
        (record) =>
          toNestedRows(valueOf(record, column.key)) as unknown as Values[],
      )
      const inner = innerColumns(
        column,
        lines.flat().map((values) => ({ values })),
      )
      const text = (value: unknown) =>
        value && typeof value === 'object'
          ? JSON.stringify(value)
          : String(value ?? '')
      return {
        data: records.flatMap((record, index) =>
          lines[index].map((line) => [
            ...(owner ? [text(valueOf(record, owner.key))] : []),
            ...inner.map((item) => text(line[item.key])),
          ]),
        ),
        headers: [
          ...(owner ? [owner.label] : []),
          ...inner.map((item) => item.label),
        ],
        name: column.label,
        summary: {
          header: column.label,
          values: lines.map((items) => countLabel(items.length)),
        },
      }
    })
}
