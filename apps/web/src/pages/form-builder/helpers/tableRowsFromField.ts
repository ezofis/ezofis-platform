// "From a field" table rows: the row count follows a Number field in the same
// form (e.g. "How many cars?" = 3 gives rows Car 1, Car 2, Car 3). With
// "Same for all rows" on, people fill one row and it is copied to every row.

export const MAX_ROWS_FROM_FIELD = 100

// Reserved row key (like `_dynamicColumns`) that remembers the
// "Same for all rows" choice inside the field's own value.
export const SAME_FOR_ALL_KEY = '_sameForAll'

type Column = { id: string; name?: string; type?: string }
type Row = Record<string, unknown>
type RowsSpec =
  | {
      allowSameForAllRows?: boolean
      rowCountFieldId?: string
      rowLabelPrefix?: string
      rowsType?: string
      tableRowsType?: string
    }
  | null
  | undefined

export const isRowsFromField = (specific: RowsSpec) =>
  (specific?.rowsType || specific?.tableRowsType) === 'FROM_FIELD'

// Rows to show: the source field's value as a whole number, 0 when it is
// empty or not a number.
export const getRowCountFromField = (
  specific: RowsSpec,
  formModel: Record<string, unknown> | undefined,
): number => {
  const sourceId = specific?.rowCountFieldId
  if (!sourceId) return 0
  const n = Math.floor(Number(formModel?.[sourceId]))
  if (!Number.isFinite(n) || n < 1) return 0
  return Math.min(n, MAX_ROWS_FROM_FIELD)
}

export const getRowLabelPrefix = (specific: RowsSpec, columns: Column[]) => {
  const custom = String(specific?.rowLabelPrefix ?? '').trim()
  if (custom) return custom
  const first = String(columns[0]?.name ?? '').trim()
  if (!first) return 'Row'
  return first.charAt(0).toUpperCase() + first.slice(1)
}

export const getRowLabelFromField = (
  specific: RowsSpec,
  columns: Column[],
  rowIndex: number,
) => `${getRowLabelPrefix(specific, columns)} ${rowIndex + 1}`

// "Same for all" is on unless the stored rows say otherwise, and only
// matters when the setting allows it and there is more than one row.
export const isSameForAllRows = (
  specific: RowsSpec,
  rows: Row[],
  rowCount: number,
) =>
  specific?.allowSameForAllRows !== false &&
  rowCount > 1 &&
  rows[0]?.[SAME_FOR_ALL_KEY] !== false

const copyValues = (from: Row | undefined, to: Row): Row => {
  const next: Row = { _rowId: to._rowId }
  for (const [key, val] of Object.entries(from ?? {})) {
    if (key === '_rowId') continue
    next[key] = val
  }
  return next
}

// Grows or shrinks the stored rows to `rowCount`, keeping what was typed,
// copying the first row everywhere when `sameForAll` is on, and writing each
// row's label into the table's Label column when it has one.
export const syncRowsFromField = (
  raw: Row[],
  options: {
    columns: Column[]
    rowCount: number
    sameForAll: boolean
    specific: RowsSpec
    createRow: () => Row
  },
): Row[] => {
  const { columns, createRow, rowCount, sameForAll, specific } = options
  const labelCol = columns.find((c) => c.type === 'LABEL')
  const rows: Row[] = []
  for (let i = 0; i < rowCount; i += 1) {
    const existing = raw[i] ?? createRow()
    const row =
      sameForAll && i > 0 ? copyValues(rows[0], existing) : { ...existing }
    row[SAME_FOR_ALL_KEY] = sameForAll
    if (labelCol) {
      row[labelCol.id] = getRowLabelFromField(specific, columns, i)
    }
    rows.push(row)
  }
  return rows
}

export const rowsNeedSync = (current: Row[], next: Row[]) =>
  current.length !== next.length ||
  next.some((row, i) => {
    const cur = current[i] ?? {}
    return Object.keys(row).some(
      (k) =>
        k !== '_rowId' && JSON.stringify(row[k]) !== JSON.stringify(cur[k]),
    )
  })
