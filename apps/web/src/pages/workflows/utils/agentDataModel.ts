import type {
  Cell,
  ColumnType,
  DataColumn,
  DataIssue,
  Row,
} from '@/api/v6/agentData'

/** Grid rows are edited as plain text; the server turns the text into numbers and checks it again on Save. */
export type TextRow = Record<string, string>

export const normName = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')

export const cellText = (value: Cell | undefined): string => {
  if (value === null || value === undefined) return ''
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  return String(value)
}

export const toTextRows = (rows: Row[], columns: DataColumn[]): TextRow[] =>
  rows.map((r) =>
    Object.fromEntries(columns.map((c) => [c.name, cellText(r[c.name])])),
  )

export const emptyRow = (columns: Array<{ name: string }>): TextRow =>
  Object.fromEntries(columns.map((c) => [c.name, '']))

const isBlank = (row: TextRow) => Object.values(row).every((v) => !v.trim())

export const sameRows = (a: TextRow[], b: TextRow[]) =>
  JSON.stringify(a.filter((r) => !isBlank(r))) ===
  JSON.stringify(b.filter((r) => !isBlank(r)))

/** Cells of text copied from a sheet (tabs) or a CSV file; quoted cells may hold line breaks. */
export function parsePasted(text: string): string[][] {
  const src = text.replace(/\r\n?/g, '\n')
  const first = src.split('\n').find((l) => l.trim()) ?? ''
  const delimiter = first.includes('\t')
    ? '\t'
    : (first.match(/[;,|]/g) ?? [])[0] === ';'
      ? ';'
      : first.includes(',')
        ? ','
        : '\t'
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"'
        i += 1
      } else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"' && cell === '') quoted = true
    else if (ch === delimiter) {
      row.push(cell.trim())
      cell = ''
    } else if (ch === '\n') {
      row.push(cell.trim())
      rows.push(row)
      row = []
      cell = ''
    } else cell += ch
  }
  row.push(cell.trim())
  rows.push(row)
  return rows.filter((r) => r.some((c) => c))
}

/** Pasted cells -> rows. A first line that names the table's columns is the header (columns are matched by name); otherwise cells go in column order. */
export function pasteToRows(
  text: string,
  columns: DataColumn[],
): { header: boolean; ignored: string[]; rows: TextRow[] } {
  const grid = parsePasted(text)
  if (!grid.length) return { header: false, ignored: [], rows: [] }
  const byNorm = new Map(columns.map((c) => [normName(c.name), c.name]))
  const hits = grid[0].filter((h) => byNorm.has(normName(h))).length
  const header =
    hits >= 1 && hits * 2 >= Math.min(columns.length, grid[0].length)
  const mapping = header
    ? grid[0].map((h) => byNorm.get(normName(h)) ?? null)
    : columns.map((c) => c.name)
  const body = header ? grid.slice(1) : grid
  const ignored = header
    ? grid[0].filter((h, i) => h && mapping[i] === null)
    : []
  const rows = body.map((cells) => {
    const row = emptyRow(columns)
    mapping.forEach((name, i) => {
      if (name) row[name] = cells[i] ?? ''
    })
    return row
  })
  return { header, ignored, rows }
}

const keyOf = (row: TextRow, keys: string[]) =>
  keys.map((k) => (row[k] ?? '').trim().toUpperCase()).join('\u001f')

/** A copy of row `index` placed below it, with a key that is not used yet ("A1 copy", "A1 copy 2"). */
export function duplicateRow(
  rows: TextRow[],
  index: number,
  keys: string[],
): TextRow[] {
  const source = rows[index]
  if (!source) return rows
  const copy = { ...source }
  const k0 = keys[0]
  if (k0) {
    const base = source[k0] ?? ''
    let candidate = `${base} copy`
    let n = 2
    while (
      rows.some(
        (r) => keyOf({ ...copy, [k0]: candidate }, keys) === keyOf(r, keys),
      )
    ) {
      candidate = `${base} copy ${n}`
      n += 1
    }
    copy[k0] = candidate
  }
  return [...rows.slice(0, index + 1), copy, ...rows.slice(index + 1)]
}

const numberLike = /^[\s$€£¥₹(+-]*[\d.,\s]+[)\s]*(?:[A-Za-z]{3})?\s*$/

/** What can be said before Save (the server checks everything again): empty and repeated keys, numbers, yes/no. */
export function checkRows(
  columns: DataColumn[],
  keys: string[],
  rows: TextRow[],
): DataIssue[] {
  const issues: DataIssue[] = []
  const seen = new Map<string, number>()
  rows.forEach((row, i) => {
    if (isBlank(row)) return
    const n = i + 1
    if (keys.length && keys.some((k) => !(row[k] ?? '').trim())) {
      issues.push({
        column: keys.find((k) => !(row[k] ?? '').trim()),
        message: `Row ${n}: the key (${keys.join(', ')}) is empty.`,
        row: n,
      })
    } else if (keys.length) {
      const k = keyOf(row, keys)
      const prev = seen.get(k)
      if (prev) {
        issues.push({
          column: keys[0],
          message: `Row ${n}: the key '${keys.map((c) => row[c]).join(' / ')}' is already used by row ${prev}.`,
          row: n,
        })
      } else seen.set(k, n)
    }
    for (const c of columns) {
      const v = (row[c.name] ?? '').trim()
      if (!v) continue
      if ((c.type === 'number' || c.type === 'money') && !numberLike.test(v)) {
        issues.push({
          column: c.name,
          message: `Row ${n}, ${c.name}: '${v.slice(0, 30)}' is not a number.`,
          row: n,
        })
      } else if (
        c.type === 'yes_no' &&
        !['0', '1', 'false', 'n', 'no', 'true', 'x', 'y', 'yes'].includes(
          v.toLowerCase(),
        )
      ) {
        issues.push({
          column: c.name,
          message: `Row ${n}, ${c.name}: '${v.slice(0, 30)}' is not Yes or No.`,
          row: n,
        })
      }
    }
  })
  return issues
}

/** Issues by "row:column" (cell) and "row" (whole row) so the grid can mark them. */
export function issueIndex(issues: DataIssue[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const i of issues) {
    if (i.row == null) continue
    const k = i.column ? `${i.row}:${i.column}` : `${i.row}`
    if (!out.has(k)) out.set(k, i.message)
  }
  return out
}

export const columnNameProblem = (
  name: string,
  others: string[],
): string | null => {
  if (!name.trim()) return 'A column needs a name.'
  if (name.startsWith('_')) return 'A name cannot start with an underscore.'
  if (others.some((o) => normName(o) === normName(name)))
    return 'Another column has almost the same name.'
  return null
}

/** The name the agent types for a table, from the words a person typed ("Price book" -> "Price-book"). */
export const tableNameFrom = (text: string) =>
  text
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9_.-]/g, '')
    .replace(/^[^A-Za-z0-9]+/, '')
    .slice(0, 63)

const yesNoWords = ['false', 'n', 'no', 'true', 'y', 'yes']

/** The type a column looks like from its cells; Text when in doubt. */
export function guessType(name: string, cells: string[]): ColumnType {
  const values = cells.map((v) => v.trim()).filter(Boolean)
  if (!values.length) return 'text'
  if (values.every((v) => yesNoWords.includes(v.toLowerCase()))) return 'yes_no'
  // a leading zero marks a code, not a quantity
  if (!values.every((v) => numberLike.test(v) && !/^0\d/.test(v)))
    return 'text'
  return /price|cost|amount|msrp|rate|fee/i.test(name) ||
    values.some((v) => /[$€£¥₹]/.test(v))
    ? 'money'
    : 'number'
}

export const SEVERITY_LABELS: Record<string, string> = {
  block: 'Blocks',
  info: 'Information',
  review: 'Needs review',
}

/** Words of a pasted base quote line list -> text the test sends as is. */
export const splitList = (text: string): string[] =>
  text
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean)
