import type { MessageDescriptor } from '@lingui/core'
import { msg } from '@lingui/core/macro'
import type {
  DataTableAccess,
  DataTableColumn,
  DataTableColumnType,
  DataTableSource,
  DataTableSourceField,
  DataTableSourcePreview,
  DataTableSourceType,
  TableAiDraft,
} from '@/api/v6/dataTables'
import {
  COLUMN_TYPE_OPTIONS,
  humanize,
  suggestSourceField,
} from './tableHelpers'

/** Data and rules of the New Table chat; the screens are TableCreate and TableChatBuilder. */

export type ChatChange = {
  kind: 'added' | 'changed' | 'removed'
  label: string
  type: DataTableColumnType
}

/** A column with an id that stays the same while it is renamed or moved. */
export type ChatColumn = DataTableColumn & { id: string }

export type ChatMessage = {
  changes?: ChatChange[]
  /** Offers to connect a source the person named; `text` is what they asked. */
  connect?: { text: string; type: DataTableSourceType }
  id: string
  /** The message that could not be answered, to send again. */
  retryText?: string
  role: 'assistant' | 'user'
  text: string
  /** How the AI got to this answer, and how long it took. */
  thought?: { seconds: number; steps: string[] }
}

export type ChatRow = { id: string; values: Record<string, string> }

export type ChatSession = {
  messages: ChatMessage[]
  table: ChatTable
  /** One entry per change made by the chat, oldest first. */
  undo: Array<{ after: ChatTable; before: ChatTable; messageId: string }>
}

export type ChatTable = {
  access: DataTableAccess[]
  columns: ChatColumn[]
  description: string
  /** An Excel / CSV file whose rows are added when the table is created. */
  file: null | (DataTableSourcePreview & { file: File })
  /** Create the table with the rows typed or suggested here. */
  keepRows: boolean
  name: string
  rows: ChatRow[]
  /** The connection its rows come from, with what was read from it. */
  source: null | { preview: DataTableSourcePreview; settings: DataTableSource }
}

/** What the chat and the step-by-step wizard hand to each other. */
export type TableDraft = {
  access: DataTableAccess[]
  columns: Array<DataTableColumn & { id?: string }>
  description: string
  file: File | null
  name: string
  source: DataTableSource | null
}

export const columnTypeIcon = (type: DataTableColumnType) =>
  COLUMN_TYPE_OPTIONS.find((option) => option.id === type)?.icon ||
  'lucide:type'

export const columnTypeLabel = (type: DataTableColumnType) =>
  COLUMN_TYPE_OPTIONS.find((option) => option.id === type)?.label || msg`Text`

let lastId = 0
export const newId = () => `c${++lastId}`

export const emptySession = (): ChatSession => ({
  messages: [],
  table: {
    access: [],
    columns: [],
    description: '',
    file: null,
    keepRows: false,
    name: '',
    rows: [],
    source: null,
  },
  undo: [],
})

export const newChatColumn = (
  label = '',
  type: DataTableColumnType = 'TEXT',
  sourceField: null | string = null,
): ChatColumn => ({
  id: newId(),
  key: '',
  label,
  required: false,
  sourceField,
  type,
})

/** The table as the AI answered it: columns it kept stay the same column. */
export const applyAiDraft = (
  table: ChatTable,
  draft: TableAiDraft,
): ChatTable => {
  const columns = draft.columns.map((column): ChatColumn => {
    const existing = table.columns.find((item) => item.id === column.id)
    const inner =
      column.type === 'TABLE'
        ? (column.columns || []).map((item) => ({
            ...newInnerColumn(item.label, item.type),
            sourceField:
              existing?.columns?.find((old) => old.label === item.label)
                ?.sourceField || null,
          }))
        : undefined
    return {
      ...(existing ||
        newChatColumn('', 'TEXT', sourceFieldFor(table, column.label))),
      columns: inner,
      label: column.label,
      type: column.type,
    }
  })

  const rows = draft.clearRows ? [] : [...table.rows]
  // A file or a connection brings its own rows.
  if (!table.file && !table.source) {
    for (const row of draft.rows) {
      const values: Record<string, string> = {}
      for (const column of columns) {
        const value = row[column.label]
        if (value) values[column.id] = value
      }
      rows.push({ id: newId(), values })
    }
  }
  return {
    ...table,
    columns,
    description: draft.description,
    name: draft.name,
    rows,
  }
}

const newInnerColumn = (
  label: string,
  type: DataTableColumnType,
): DataTableColumn => ({
  key: '',
  label,
  required: false,
  sourceField: null,
  type,
})

/** Columns added, changed and removed between two versions, for the chat. */
export const columnChanges = (
  before: ChatTable,
  after: ChatTable,
): ChatChange[] => {
  const changes: ChatChange[] = []
  for (const column of after.columns) {
    const old = before.columns.find((item) => item.id === column.id)
    const { label, type } = column
    if (!old) changes.push({ kind: 'added', label, type })
    else if (old.label !== label || old.type !== type)
      changes.push({ kind: 'changed', label, type })
  }
  for (const { id, label, type } of before.columns)
    if (!after.columns.some((item) => item.id === id))
      changes.push({ kind: 'removed', label, type })
  return changes
}

/** Whether the chat changed anything the person would want to undo. */
export const isSameTable = (a: ChatTable, b: ChatTable) =>
  a.name === b.name &&
  a.description === b.description &&
  a.file === b.file &&
  a.source === b.source &&
  JSON.stringify([a.columns, a.rows]) === JSON.stringify([b.columns, b.rows])

const csvLine = (cells: string[]) =>
  cells.map((cell) => `"${cell.replace(/"/g, '""')}"`).join(',')

const csvFile = (lines: string[][], name: string) =>
  new File([lines.map(csvLine).join('\r\n')], name, { type: 'text/csv' })

/**
 * The typed rows as a CSV file, so they are added with the same import as an uploaded file.
 * `headers` has each column's heading in it (never two the same), by column id. Null without rows.
 */
export const rowsToFile = (
  table: ChatTable,
  fileName: string,
): null | { file: File; headers: Map<string, string> } => {
  // A list inside a row can't be typed here.
  const columns = table.columns.filter((column) => column.type !== 'TABLE')
  const rows = table.rows
    .map((row) => columns.map((column) => row.values[column.id] || ''))
    .filter((row) => row.some((cell) => cell.trim()))
  if (!rows.length) return null

  const headers = new Map<string, string>()
  const used = new Set<string>()
  for (const column of columns) {
    let header = column.label.trim()
    for (let n = 2; used.has(header.toLowerCase()); n += 1)
      header = `${column.label.trim()} ${n}`
    used.add(header.toLowerCase())
    headers.set(column.id, header)
  }
  return { file: csvFile([[...headers.values()], ...rows], fileName), headers }
}

/** Cells copied from Excel or Google Sheets (tabs between cells), as a CSV file; null for anything else. */
export const pastedCellsFile = (text: string, fileName: string) => {
  const lines = text
    .replace(/\r/g, '')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => line.split('\t').map((cell) => cell.trim()))
  const width = lines[0]?.length ?? 0
  return lines.length > 1 &&
    width > 1 &&
    lines.every((line) => line.length === width)
    ? csvFile(lines, fileName)
    : null
}

/** What the wizard starts with when the person switches to Build Manually. */
export const toTableDraft = (
  table: ChatTable,
  fileName: string,
): TableDraft => {
  const typed =
    table.keepRows && !table.file && !table.source
      ? rowsToFile(table, fileName)
      : null
  return {
    access: table.access,
    columns: table.columns.map((column) => ({
      ...column,
      sourceField:
        table.file || table.source
          ? column.sourceField
          : typed?.headers.get(column.id) || null,
    })),
    description: table.description,
    file: table.file?.file || typed?.file || null,
    name: table.name,
    source: table.source?.settings ?? null,
  }
}

/** The chat's table with what the person changed in the wizard. */
export const fromTableDraft = (
  table: ChatTable,
  draft: TableDraft,
): ChatTable => ({
  ...table,
  access: draft.access,
  columns: draft.columns
    .filter((column) => column.label.trim())
    .map((column) => ({
      ...column,
      id: column.id || newId(),
      sourceField: table.file || table.source ? column.sourceField : null,
    })),
  description: draft.description,
  name: draft.name,
  source:
    table.source && draft.source
      ? { ...table.source, settings: draft.source }
      : table.source,
})

const FILLER =
  /^(?:(?:please|kindly|can|could|you|i|we|need|want|would|like|to|create|make|build|add|new|an?|the|my|our|me|us|columns?|fields?|table|for|called|named|in|this|remove|delete|drop|rename|change)\b\s*)+/i

/** What a message is about, in a few words ("HR documents"), or '' when that isn't clear. */
export const requestSubject = (message: string): string => {
  const text = message
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[.?!]+$/, '')
  const about = text.match(
    /\b(?:table|list|register|tracker|column|field)s?\s+(?:for|of|about|to (?:track|manage|store|keep))\s+(.+)/i,
  )?.[1]
  const subject = (about || text)
    .replace(FILLER, '')
    .split(/\s+(?:with|having|including|containing|and|to)\s+|[,:;]/i)[0]
    .replace(/(?:\s+(?:columns?|fields?|tables?|please|plz))+$/i, '')
    .trim()
  if (!subject || subject.split(' ').length > 5 || subject.length > 40)
    return ''
  return subject.replace(/\b(?:hr|po|crm|gst|vat)\b/gi, (word) =>
    word.toUpperCase(),
  )
}

/** What to show while the AI works on a message, step by step. */
export const thinkingSteps = (
  message: string,
  columnCount: number,
  tableName: string,
): MessageDescriptor[] => {
  const about = requestSubject(message)
  if (!columnCount)
    return [
      about
        ? msg`Analyzing your ${about} requirements`
        : msg`Analyzing your requirements`,
      about
        ? msg`Choosing the right columns for ${about}`
        : msg`Choosing the right columns`,
      msg`Picking the best type for each column`,
      msg`Putting your table together`,
    ]
  if (/\b(?:rows?|samples?|records?)\b/i.test(message))
    return [
      msg`Looking at the columns in ${tableName}`,
      msg`Writing rows that fit ${tableName}`,
      msg`Checking each value against its column`,
    ]
  if (/\b(?:suggest|recommend|more columns|what else|missing)\b/i.test(message))
    return [
      msg`Reviewing what ${tableName} already tracks`,
      msg`Looking for useful details that are missing`,
      msg`Choosing the columns to suggest`,
    ]
  if (/\b(?:remove|delete|drop)\b/i.test(message) && about)
    return [
      msg`Finding ${about} in ${tableName}`,
      msg`Checking the columns that stay`,
      msg`Updating ${tableName}`,
    ]
  if (/\b(?:add|need|include|insert)\b/i.test(message) && about)
    return [
      msg`Analyzing your request for ${about}`,
      msg`Finding the best place for it in ${tableName}`,
      msg`Picking the right column type`,
    ]
  return [
    about ? msg`Thinking about “${about}”` : msg`Thinking about your request`,
    msg`Checking the columns in ${tableName}`,
    msg`Preparing the changes`,
  ]
}

const SOURCE_NAMES: Array<[DataTableSourceType, RegExp]> = [
  ['QUICKBOOKS', /\bquick\s?books?\b|\bqbo\b/i],
  ['GOOGLE_SHEETS', /\bgoogle\s?(?:spread)?sheets?\b|\bgsheets?\b/i],
  ['ONEDRIVE', /\bone\s?drive\b/i],
  ['DROPBOX', /\bdrop\s?box\b/i],
  ['SAP_XSUAA', /\bsap\b/i],
]

/** The connection a message asks for ("vendors from QuickBooks"), if any. */
export const requestedSource = (
  message: string,
  table: ChatTable,
): DataTableSourceType | null => {
  const type = SOURCE_NAMES.find(([, name]) => name.test(message))?.[0]
  if (!type) return null
  // Already connected: opens it again only to change it.
  if (table.source?.settings.type === type)
    return /\b(?:re)?connect|\b(?:link|sync)\b/i.test(message) ? type : null
  // Once there is a table, "add a QuickBooks ID column" is only about a column.
  return !table.columns.length ||
    /\b(?:connect|sync|import|pull|fetch|link|load|data|records?|from)\b/i.test(
      message,
    )
    ? type
    : null
}

/** A column that reads a field of a connection or a file. */
export const columnFromField = (
  field: DataTableSourceField,
  label = humanize(field.name),
): ChatColumn => ({
  ...newChatColumn(label, field.type, field.name),
  columns: field.subFields?.map((name) => ({
    ...newInnerColumn(name, 'TEXT'),
    sourceField: name,
  })),
})

/** The unused field of the table's connection that a new column is about. */
const sourceFieldFor = (table: ChatTable, label: string) => {
  const used = table.columns.map((column) => column.sourceField)
  const names = (table.source?.preview.fields ?? [])
    .map((field) => field.name)
    .filter((name) => !used.includes(name))
  return suggestSourceField(label, names) || null
}

const MAX_FIRST_FIELDS = 12
const TECHNICAL_FIELD =
  /(?:^|\.)(?:id|value|synctoken|sparse|domain)$|^metadata\./i

/** The table reading from a connection: its columns are kept and matched to fields, or made from the fields. */
export const connectSource = (
  table: ChatTable,
  settings: DataTableSource,
  preview: DataTableSourcePreview,
  name: string,
): ChatTable => {
  const names = preview.fields.map((field) => field.name)
  const used = new Set<string>()
  const matched = table.columns.map((column) => {
    const free = names.filter((field) => !used.has(field))
    const sourceField = suggestSourceField(column.label, free) || null
    if (sourceField) used.add(sourceField)
    return { ...column, sourceField }
  })
  // Business records come with dozens of fields: start with the ones that hold something.
  const useful = preview.fields.filter(
    (field) => field.sample && !TECHNICAL_FIELD.test(field.name),
  )
  const first = (useful.length ? useful : preview.fields).slice(
    0,
    MAX_FIRST_FIELDS,
  )
  return {
    ...table,
    columns: used.size
      ? matched
      : [...matched, ...first.map((field) => columnFromField(field))],
    file: null,
    name: table.name || name,
    rows: [],
    source: { preview, settings },
  }
}
