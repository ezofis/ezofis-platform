import { msg } from '@lingui/core/macro'
import { useLingui } from '@lingui/react/macro'
import type {
  DataTableColumn,
  DataTableColumnType,
  DataTableNestedRows,
  DataTableSource,
  DataTableSourceType,
} from '@/api/v6/dataTables'
import Badge, { type BadgeColor } from '@/components/base/Badge'
import {
  buildSlaStepColumns,
  SLA_STEPS_LABEL,
} from '@/pages/forms/utils/slaForm'

export const DATA_TABLES_KEY = ['data-tables']

export const SOURCE_META: Record<
  DataTableSourceType,
  {
    color: BadgeColor
    description: ReturnType<typeof msg>
    icon: string
    label: ReturnType<typeof msg>
  }
> = {
  DROPBOX: {
    color: 'indigo',
    description: msg`Keep the table in step with an Excel or CSV file in Dropbox.`,
    icon: 'logos:dropbox',
    label: msg`Dropbox`,
  },
  GOOGLE_SHEETS: {
    color: 'green',
    description: msg`Keep the table in step with a Google Sheet (its first tab).`,
    icon: 'brand:google-sheets',
    label: msg`Google Sheets`,
  },
  MANUAL: {
    color: 'violet',
    description: msg`Define the columns yourself and add rows by hand or import them.`,
    icon: 'lucide:table-2',
    label: msg`Manual`,
  },
  ONEDRIVE: {
    color: 'blue',
    description: msg`Keep the table in step with an Excel or CSV file in OneDrive.`,
    icon: 'logos:microsoft-onedrive',
    label: msg`OneDrive`,
  },
  QUICKBOOKS: {
    color: 'green',
    description: msg`Sync customers, vendors, items, purchase orders and more from QuickBooks.`,
    icon: 'logos:quickbooks',
    label: msg`QuickBooks`,
  },
  SAP_XSUAA: {
    color: 'cyan',
    description: msg`Sync purchase orders from SAP BTP.`,
    icon: 'logos:sap',
    label: msg`SAP BTP`,
  },
  SLA: {
    color: 'orange',
    description: msg`Time limit rules for your workflows. The columns are ready-made; each row is one rule.`,
    icon: 'lucide:timer',
    label: msg`SLA`,
  },
}

/**
 * Not offered for new tables, though the API can read them; a table already on one still shows it.
 * Dropbox: until it is switched on. SAP: its sign-in is fixed to a trial account and nothing asks for
 * the customer's SAP server address.
 */
const HIDDEN_SOURCES = ['DROPBOX', 'SAP_XSUAA']

/** Whether a source can be chosen for a table that now reads from `current`. */
export const isSourceOffered = (code: string, current?: string) =>
  !HIDDEN_SOURCES.includes(code) || code === current

/** Icons for every connection type, including ones tables can't read yet. */
export const PROVIDER_ICONS: Record<string, string> = {
  DROPBOX: 'logos:dropbox',
  GCP: 'logos:google-cloud',
  GMAIL: 'logos:google-gmail',
  GOOGLE_DRIVE: 'logos:google-drive',
  GOOGLE_SHEETS: 'brand:google-sheets',
  ONEDRIVE: 'logos:microsoft-onedrive',
  OUTLOOK: 'vscode-icons:file-type-outlook',
  QUICKBOOKS: 'logos:quickbooks',
  SAP: 'logos:sap',
  SAP_XSUAA: 'logos:sap',
  TEAMS: 'logos:microsoft-teams',
}

/** A missing value reads as a hint (blue), not a failure (red). */
export const INFO_HINT_CLASSNAMES = {
  error: 'text-blue-11',
  input: 'data-[error]:border-blue-7 data-[error]:ring-blue-5',
}

export const COLUMN_TYPE_OPTIONS: Array<{
  description: ReturnType<typeof msg>
  icon: string
  id: DataTableColumnType
  label: ReturnType<typeof msg>
}> = [
  {
    description: msg`Short text, one line`,
    icon: 'lucide:type',
    id: 'TEXT',
    label: msg`Text`,
  },
  {
    description: msg`Long text over several lines`,
    icon: 'lucide:align-left',
    id: 'LONG_TEXT',
    label: msg`Paragraph`,
  },
  {
    description: msg`Whole or decimal numbers`,
    icon: 'lucide:hash',
    id: 'NUMBER',
    label: msg`Number`,
  },
  {
    description: msg`Money amounts`,
    icon: 'lucide:banknote',
    id: 'CURRENCY',
    label: msg`Currency`,
  },
  {
    description: msg`A calendar date`,
    icon: 'lucide:calendar',
    id: 'DATE',
    label: msg`Date`,
  },
  {
    description: msg`A date with a time`,
    icon: 'lucide:calendar-clock',
    id: 'DATETIME',
    label: msg`Date & time`,
  },
  {
    description: msg`A tick or a cross`,
    icon: 'lucide:square-check',
    id: 'BOOLEAN',
    label: msg`Yes / No`,
  },
  {
    description: msg`An email address`,
    icon: 'lucide:mail',
    id: 'EMAIL',
    label: msg`Email`,
  },
  {
    description: msg`A phone number`,
    icon: 'lucide:phone',
    id: 'PHONE',
    label: msg`Phone`,
  },
  {
    description: msg`A web address`,
    icon: 'lucide:link',
    id: 'URL',
    label: msg`Link`,
  },
  {
    description: msg`A list of rows inside the row, e.g. a bill's lines`,
    icon: 'lucide:table-2',
    id: 'TABLE',
    label: msg`Table`,
  },
]

/** "BillAddr.City" → "Bill Addr City", "DocNumber" → "Doc Number". */
export const humanize = (field: string) =>
  field
    .replace(/\./g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()

/** A TABLE value as a list of rows; accepts the array or its JSON text. */
export const toNestedRows = (value: unknown): DataTableNestedRows => {
  if (Array.isArray(value)) return value as DataTableNestedRows
  if (typeof value === 'string' && value.trim().startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(value)
      return Array.isArray(parsed) ? (parsed as DataTableNestedRows) : []
    } catch {
      return []
    }
  }
  return []
}

/** A table column's own columns; without a set list, the names its lines use. */
export const innerColumns = (
  column: DataTableColumn,
  rows: { values: object }[],
): DataTableColumn[] =>
  column.columns?.length
    ? column.columns
    : [...new Set(rows.flatMap((row) => Object.keys(row.values)))].map(
        (key) => ({ key, label: key, required: false, type: 'TEXT' }),
      )

/** Auto sync choices. NEW adds the source's new records as they appear; the others refresh every row. */
export const SYNC_INTERVALS = [
  {
    description: msg`Checks every 5 minutes and adds new or changed records. Rows already here stay.`,
    id: 'NEW',
    label: msg`When new records are added`,
  },
  {
    description: msg`Refreshes all rows with the latest data.`,
    id: '15',
    label: msg`Every 15 minutes`,
  },
  {
    description: msg`Refreshes all rows with the latest data.`,
    id: '60',
    label: msg`Every hour`,
  },
  {
    description: msg`Refreshes all rows with the latest data.`,
    id: '360',
    label: msg`Every 6 hours`,
  },
  {
    description: msg`Refreshes all rows with the latest data.`,
    id: '1440',
    label: msg`Every day`,
  },
  {
    description: msg`Syncs only when you click Sync now.`,
    id: '0',
    label: msg`Off`,
  },
]

export const syncOptionId = (source: {
  syncIntervalMinutes: number
  syncMode?: 'NEW' | 'REPLACE'
}) => (source.syncMode === 'NEW' ? 'NEW' : String(source.syncIntervalMinutes))

export const emptySource = (): DataTableSource => ({
  connectorId: null,
  entity: null,
  filePath: null,
  sheetName: null,
  syncIntervalMinutes: 0,
  type: 'MANUAL',
})

export const isSyncedSource = (type?: DataTableSourceType | string) =>
  Boolean(type) && !isByHandSource(type)

/** Rows are typed in: no connection, no sync. */
export const isByHandSource = (type?: DataTableSourceType | string) =>
  type === 'MANUAL' || type === 'SLA'

/**
 * An SLA table has the SLA form's columns. The API finds them by label when an
 * SLA runs, so labels are not translated and the wizard keeps them fixed.
 */
export const slaTableColumns = (): DataTableColumn[] => [
  { key: 'policy_name', label: 'Policy Name', required: true, type: 'TEXT' },
  {
    key: 'description',
    label: 'Description',
    required: false,
    type: 'LONG_TEXT',
  },
  {
    columns: buildSlaStepColumns().map((column) => ({
      key: column.id,
      label: column.label,
      required: false,
      type: column.type === 'NUMBER' ? ('NUMBER' as const) : ('TEXT' as const),
    })),
    key: 'sla_steps',
    label: SLA_STEPS_LABEL,
    required: true,
    type: 'TABLE',
  },
]

/**
 * Best source field for a column: same name ignoring case, spaces and
 * punctuation ("PO Number" ↔ "PONumber"), else one that ends with or contains
 * the column name ("Vendor" ↔ "VendorRef.name").
 */
export const suggestSourceField = (label: string, fields: string[]) => {
  const norm = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '')
  const target = norm(label)
  if (!target) return ''
  return (
    fields.find((field) => norm(field) === target) ||
    fields.find((field) => norm(field.split('.').pop() || '') === target) ||
    fields.find((field) => norm(field).includes(target)) ||
    ''
  )
}

export function TableSourceBadge({ type }: { type: DataTableSourceType }) {
  const { i18n } = useLingui()
  const meta = SOURCE_META[type] ?? SOURCE_META.MANUAL
  return <Badge color={meta.color} label={i18n._(meta.label)} />
}
