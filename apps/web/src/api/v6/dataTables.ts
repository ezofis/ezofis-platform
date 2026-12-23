import type { AxiosRequestConfig } from 'axios'
import authUserStore from '@/stores/authUserStore'
import { axiosV6 } from '../axios'
import { getV6ApiErrorMessage } from './auth'

/**
 * Data tables (Settings › Tables): user-defined tables filled by hand or
 * synced from OneDrive / QuickBooks; forms use them for lookups.
 * GET / POST /data-tables, GET / PUT / DELETE /data-tables/{id},
 * POST /data-tables/{id}/sync, POST /data-tables/source-columns,
 * GET / POST /data-tables/{id}/rows, PUT /data-tables/{id}/rows/{rowId},
 * POST /data-tables/{id}/rows/delete.
 */

export type ConnectorFileEntry = {
  isFolder: boolean
  modifiedAtUtc?: null | string
  name: string
  path: string
  sizeBytes?: null | number
}
export type ConnectorOption = {
  connected: boolean
  createdAtUtc: string
  /** The signed-in account, e.g. the Google or Microsoft email. */
  email: string
  id: string
  name: string
  status: string
}
export type DataTable = {
  access: DataTableAccess[]
  columns: DataTableColumn[]
  createdAtUtc: string
  createdBy: null | string
  createdByName: null | string
  description: null | string
  id: string
  lastSyncedAtUtc: null | string
  lastSyncError: null | string
  modifiedAtUtc: string
  modifiedByName: null | string
  name: string
  permissions: DataTablePermissions
  rowCount: number
  source: DataTableSource
}

export type DataTableAccess = {
  canAdd: boolean
  canDelete: boolean
  canEdit: boolean
  canView: boolean
  principalId: string
  principalName?: null | string
  principalType: DataTablePrincipalType
}

export type DataTableChange = {
  action:
    | 'add'
    | 'create'
    | 'delete'
    | 'drop'
    | 'import'
    | 'rename'
    | 'restore'
    | 'sync'
    | 'update'
  agent: null | string
  atUtc: string
  changedBy: string
  id: string
  newValues: null | Record<string, DataTableRowValue>
  note: null | string
  oldValues: null | Record<string, DataTableRowValue>
  rowCount: null | number
  rowId: null | string
  runId: null | string
  via: null | string
}

export type DataTableChangePage = {
  items: DataTableChange[]
  page: number
  pageSize: number
  total: number
}

export type DataTableColumn = {
  /** TABLE columns: the inner columns of each nested row (their sourceField is a nested record field). */
  columns?: DataTableColumn[] | null
  /** Key column: a row is told apart by its key columns. A repeated key is refused when adding a row, and an import updates the row with that key. */
  isKey?: boolean
  key: string
  label: string
  required: boolean
  /** Synced tables: the source field this column reads from. */
  sourceField?: null | string
  type: DataTableColumnType
}

export type DataTableColumnType =
  | 'BOOLEAN'
  | 'CURRENCY'
  | 'DATE'
  | 'DATETIME'
  | 'EMAIL'
  | 'LONG_TEXT'
  | 'NUMBER'
  | 'PHONE'
  | 'TABLE'
  | 'TEXT'
  | 'URL'

export type DataTableListItem = {
  columnCount: number
  createdByName: null | string
  description: null | string
  id: string
  lastSyncedAtUtc: null | string
  modifiedAtUtc: string
  modifiedByName: null | string
  name: string
  permissions: DataTablePermissions
  rowCount: number
  sourceType: DataTableSourceType
}

/** A TABLE column's value: a list of rows, each a field → text map. */
export type DataTableNestedRows = Array<
  Record<string, boolean | null | number | string>
>

export type DataTablePermissions = {
  canAdd: boolean
  canDelete: boolean
  canEdit: boolean
  canManage: boolean
  canView: boolean
}

export type DataTablePrincipalType = 'GROUP' | 'USER'

export type DataTableRow = {
  /** Who changed the row last and how, e.g. "Ana via MCP (Claude, key …a1b2)" or "Agent price-updater". */
  changedBy?: null | string
  id: string
  modifiedAtUtc: string
  modifiedByName: null | string
  values: Record<string, DataTableRowValue>
}

export type DataTableRowPage = {
  items: DataTableRow[]
  page: number
  pageSize: number
  total: number
}
export type DataTableRowQuery = {
  /** Per-column filters as JSON text (see buildColumnFilters); a row must match all of them. */
  filters?: string
  page: number
  pageSize: number
  search?: string
  sortBy?: string
  sortDesc?: boolean
}

export type DataTableRowValue =
  boolean | DataTableNestedRows | null | number | string

export type DataTableSource = {
  connectorId: null | string
  entity: null | string
  filePath: null | string
  sheetName: null | string
  syncIntervalMinutes: number
  /** REPLACE: each sync replaces all rows. NEW: each sync adds new records and updates changed ones. */
  syncMode?: 'NEW' | 'REPLACE'
  type: DataTableSourceType
}

export type DataTableSourceType =
  | 'DROPBOX'
  | 'GOOGLE_SHEETS'
  | 'MANUAL'
  | 'ONEDRIVE'
  | 'QUICKBOOKS'
  | 'SAP_XSUAA'
  | 'SLA'

/** File sources hold Excel/CSV files; the rest return business records. */
export const FILE_SOURCES: DataTableSourceType[] = [
  'ONEDRIVE',
  'DROPBOX',
  'GOOGLE_SHEETS',
]

export type DataTableImportMode = 'APPEND' | 'REPLACE'

export type DataTableImportResult = {
  imported: number
  mode: DataTableImportMode
  /** The import is still going on the server; the counts are those so far. */
  running?: boolean
  skipped: number
}
/** A table's last import or sync. */
export type DataTableJob = {
  error?: null | string
  kind: 'IMPORT' | 'SYNC'
  /** Rows read so far. */
  rows: number
  skipped: number
  startedAtUtc: string
  status: 'DONE' | 'FAILED' | 'RUNNING'
}

export type DataTableProvider = {
  available: boolean
  code: string
  entities: Array<{ id: string; label: string }>
  kind: 'FILE' | 'RECORDS'
  name: string
}

export type DataTableSourceField = {
  name: string
  sample: null | string
  /** List fields (type TABLE): the fields of their nested records. */
  subFields?: null | string[]
  type: DataTableColumnType
}

export type DataTableSourcePreview = {
  fields: DataTableSourceField[]
  /** Only the first rowCount records were read; the source may have more. */
  moreRows?: boolean
  rowCount: number
  /** The first few records, field name → value. */
  sampleRows?: Array<Record<string, null | string>>
  /** An uploaded Excel file's sheet names, in order (the first is the main sheet). Only when it has more than one. */
  sheets?: string[]
}
export type DataTableUpsert = {
  access: DataTableAccess[]
  columns: DataTableColumn[]
  description: string
  name: string
  source: DataTableSource
}

/** The New Table chat's answer: the whole table as it should be now. Nothing is saved. */
export type TableAiDraft = {
  clearRows: boolean
  /** `id` is the sent id of a column that stays; null for a new column. */
  columns: Array<
    TableAiInnerColumn & {
      columns?: null | TableAiInnerColumn[]
      id: null | string
    }
  >
  description: string
  name: string
  reply: string
  /** Sample rows when asked for: column label → value. */
  rows: Array<Record<string, string>>
  /** How the AI got to its answer, in short steps. */
  thinking?: string[]
}

export type TableAiDraftRequest = {
  columns: Array<
    TableAiInnerColumn & {
      columns: TableAiInnerColumn[]
      id: string
    }
  >
  description: string
  history: Array<{ role: 'assistant' | 'user'; text: string }>
  locale: string
  message: string
  name: string
}

export type TableAiInnerColumn = { label: string; type: DataTableColumnType }

const BASE_URL = '/data-tables'

const tenantHeaders = () => {
  const tenantId = authUserStore.getState().session?.tenantId || ''
  return tenantId ? { 'X-Tenant-Id': tenantId } : undefined
}

const request = async <T>(
  config: AxiosRequestConfig,
  fallback: string,
): Promise<T> => {
  try {
    const { data } = await axiosV6({
      ...config,
      headers: {
        ...tenantHeaders(),
        // A file upload: axios adds the multipart boundary.
        ...(config.data instanceof FormData
          ? { 'Content-Type': 'multipart/form-data' }
          : {}),
      },
      skipCancellation: true,
    })
    return data as T
  } catch (error) {
    const data = (error as { response?: { data?: unknown } })?.response?.data
    throw new Error(getV6ApiErrorMessage(data, fallback))
  }
}

export const listDataTables = () =>
  request<DataTableListItem[]>(
    { method: 'GET', url: BASE_URL },
    'Could not load tables.',
  )

export const getDataTable = (id: string) =>
  request<DataTable>(
    { method: 'GET', url: `${BASE_URL}/${id}` },
    'Could not load the table.',
  )

export const createDataTable = (body: DataTableUpsert) =>
  request<DataTable>(
    { data: body, method: 'POST', url: BASE_URL },
    'Could not create the table.',
  )

/** Agents (slugs) allowed to add and update the table's rows; for people who manage it. */
export const listAgentWriters = (id: string) =>
  request<string[]>(
    { method: 'GET', url: `${BASE_URL}/${id}/agents` },
    'Could not load which agents may change the table.',
  )

export const setAgentWriter = (id: string, agent: string, allowed: boolean) =>
  request<void>(
    {
      data: { allowed },
      method: 'PUT',
      url: `${BASE_URL}/${id}/agents/${encodeURIComponent(agent)}`,
    },
    'Could not save which agents may change the table.',
  )

/** Asks the AI to design or change a table that is not saved yet. */
export const draftTableWithAi = (body: TableAiDraftRequest) =>
  request<TableAiDraft>(
    { data: body, method: 'POST', url: `${BASE_URL}/ai/draft` },
    'The AI could not answer. Please try again.',
  )

export const updateDataTable = (id: string, body: DataTableUpsert) =>
  request<DataTable>(
    { data: body, method: 'PUT', url: `${BASE_URL}/${id}` },
    'Could not save the table.',
  )

/** `force` deletes a table even though an agent or workflow uses it; without it that is refused. */
export const deleteDataTable = (id: string, force = false) =>
  request<void>(
    {
      method: 'DELETE',
      params: force ? { force: true } : undefined,
      url: `${BASE_URL}/${id}`,
    },
    'Could not delete the table.',
  )

/** Removes a deleted table and its rows for good. */
export const purgeDataTable = (id: string) =>
  request<void>(
    { method: 'DELETE', url: `${BASE_URL}/${id}/permanent` },
    'Could not permanently delete the table.',
  )

export interface DataTableUsage {
  agents: { live: boolean; name: string; slug: string; writes: boolean }[]
  agentWriters: string[]
  forms: null | { formId: string; formName: string }[]
  inUse: boolean
  summary: string
  workflows: {
    published: boolean
    stageName: null | string
    workflowId: string
    workflowName: string
  }[]
}

/** What uses the table: agents, workflows and forms. */
export const getDataTableUsage = (id: string) =>
  request<DataTableUsage>(
    { method: 'GET', url: `${BASE_URL}/${id}/usage` },
    'Could not check what uses the table.',
  )

export interface DeletedDataTable {
  deletedAtUtc: string
  deletedByName: null | string
  description: null | string
  id: string
  name: string
  rowCount: number
}

/** Deleted tables the user manages; their rows are kept. */
export const listDeletedDataTables = () =>
  request<DeletedDataTable[]>(
    { method: 'GET', url: `${BASE_URL}/deleted` },
    'Could not load the deleted tables.',
  )

export const restoreDataTable = (id: string) =>
  request<DataTable>(
    { method: 'POST', url: `${BASE_URL}/${id}/restore` },
    'Could not bring the table back.',
  )

/** The table's last import or sync, or null when it had none. */
export const getDataTableJob = async (
  id: string,
): Promise<DataTableJob | null> =>
  (await request<'' | DataTableJob | null>(
    { method: 'GET', url: `${BASE_URL}/${id}/job` },
    'Could not check the progress.',
  )) || null

/** Waits for an import or sync that goes on at the server, telling its rows so far; throws when it failed. */
const followJob = async (id: string, onRows?: (rows: number) => void) => {
  for (let failures = 0; ;) {
    let job: DataTableJob | null = null
    try {
      job = await getDataTableJob(id)
      failures = 0
    } catch (error) {
      // A moment without a connection does not stop the import.
      if (++failures >= 5) throw error
    }
    if (job && job.status !== 'RUNNING') {
      if (job.status === 'FAILED')
        throw new Error(job.error || 'Import failed.')
      return job
    }
    if (!job && !failures) return null
    if (job) onRows?.(job.rows)
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
}

export const syncDataTable = async (id: string) => {
  await request<DataTable>(
    { method: 'POST', url: `${BASE_URL}/${id}/sync` },
    'Sync failed.',
  )
  // A long sync goes on after the answer.
  await followJob(id)
}

export const previewSource = (source: DataTableSource) =>
  request<DataTableSourcePreview>(
    { data: source, method: 'POST', url: `${BASE_URL}/source-preview` },
    'Could not read the source fields.',
  )

export const listDataTableProviders = () =>
  request<DataTableProvider[]>(
    { method: 'GET', url: `${BASE_URL}/providers` },
    'Could not load connection types.',
  )

/** An import that takes long goes on at the server: follows it to its end. */
const followImport = async (
  id: string,
  result: DataTableImportResult,
  onRows?: (rows: number) => void,
): Promise<DataTableImportResult> => {
  if (!result.running) return result
  onRows?.(result.imported)
  const job = await followJob(id, onRows)
  return job
    ? { imported: job.rows, mode: result.mode, skipped: job.skipped }
    : result
}

export const importDataTableRows = async (
  id: string,
  body: {
    mapping: Array<{ columnKey: string; sourceField: string }>
    mode: DataTableImportMode
    source: DataTableSource
  },
  onRows?: (rows: number) => void,
) =>
  followImport(
    id,
    await request<DataTableImportResult>(
      { data: body, method: 'POST', url: `${BASE_URL}/${id}/import` },
      'Import failed.',
    ),
    onRows,
  )

export const listDataTableRows = (id: string, query: DataTableRowQuery) =>
  request<DataTableRowPage>(
    { method: 'GET', params: query, url: `${BASE_URL}/${id}/rows` },
    'Could not load rows.',
  )

/** The table's change log, or the history of one row when rowId is given. */
export const listDataTableChanges = (
  id: string,
  query: { page: number; pageSize: number; rowId?: string },
) =>
  request<DataTableChangePage>(
    {
      method: 'GET',
      params: { page: query.page, pageSize: query.pageSize },
      url: query.rowId
        ? `${BASE_URL}/${id}/rows/${query.rowId}/history`
        : `${BASE_URL}/${id}/changes`,
    },
    'Could not load the history.',
  )

export const addDataTableRow = (
  id: string,
  values: Record<string, DataTableRowValue>,
) =>
  request<DataTableRow>(
    { data: { values }, method: 'POST', url: `${BASE_URL}/${id}/rows` },
    'Could not add the row.',
  )

export const updateDataTableRow = (
  id: string,
  rowId: string,
  values: Record<string, DataTableRowValue>,
) =>
  request<DataTableRow>(
    {
      data: { values },
      method: 'PUT',
      url: `${BASE_URL}/${id}/rows/${rowId}`,
    },
    'Could not save the row.',
  )

export const deleteDataTableRows = (id: string, rowIds: string[]) =>
  request<void>(
    { data: { rowIds }, method: 'POST', url: `${BASE_URL}/${id}/rows/delete` },
    'Could not delete the rows.',
  )

const normalizeCode = (value: unknown) =>
  String(value ?? '')
    .toUpperCase()
    .replace(/[\s_-]+/g, '')

/** Renames a connection (PUT /connector/{id}); only the name changes. */
export const renameConnector = (id: string, name: string) =>
  request<void>(
    { data: { name }, method: 'PUT', url: `/connector/${id}` },
    'Could not rename the connection.',
  )

/** Connected OneDrive / QuickBooks accounts of the tenant (GET /connector/all). */
export const listSourceConnectors = async (
  type: string,
): Promise<ConnectorOption[]> => {
  const data = await request<unknown>(
    { method: 'GET', url: '/connector/all' },
    'Could not load connections.',
  )
  const list: Record<string, unknown>[] = Array.isArray(data)
    ? data
    : ((data as { data?: unknown; items?: unknown })?.items as never) ||
      ((data as { data?: unknown })?.data as never) ||
      []
  return (
    list
      .filter((item) =>
        [
          item.providerCode,
          item.ProviderCode,
          item.connectorType,
          item.ConnectorType,
        ].some((code) => normalizeCode(code) === normalizeCode(type)),
      )
      .map((item) => ({
        connected: /^connected$/i.test(
          String(
            item.oAuthStatus ?? item.oauthStatus ?? item.OAuthStatus ?? '',
          ),
        ),
        createdAtUtc: String(item.createdAtUtc ?? item.CreatedAtUtc ?? ''),
        email: String(
          item.externalAccountEmail ?? item.ExternalAccountEmail ?? '',
        ),
        id: String(item.id ?? item.Id ?? ''),
        name: String(
          item.name ??
            item.Name ??
            item.connectorName ??
            item.externalAccountEmail ??
            '',
        ),
        status: String(
          item.oAuthStatus ?? item.oauthStatus ?? item.OAuthStatus ?? '',
        ),
      }))
      .filter((item) => item.id)
      // Signed-in connections first, newest first within each group.
      .sort(
        (a, b) =>
          Number(b.connected) - Number(a.connected) ||
          b.createdAtUtc.localeCompare(a.createdAtUtc),
      )
  )
}

/** Files and folders of a OneDrive connection (GET /connector/{id}/files). */
export const listConnectorFiles = async (
  connectorId: string,
  path: string,
): Promise<ConnectorFileEntry[]> => {
  const data = await request<{ items?: ConnectorFileEntry[] }>(
    {
      method: 'GET',
      params: path ? { path } : undefined,
      url: `/connector/${connectorId}/files`,
    },
    'Could not list files.',
  )
  return data?.items || []
}

/** Field names and samples of an Excel (.xlsx) or CSV file from the user's computer. */
export const previewUploadedFile = (file: File, sheetName?: string) => {
  const form = new FormData()
  form.append('file', file)
  if (sheetName) form.append('sheetName', sheetName)
  return request<DataTableSourcePreview>(
    { data: form, method: 'POST', url: `${BASE_URL}/file-preview` },
    'Could not read the file.',
  )
}

/** The largest Excel / CSV file the API takes. */
export const MAX_TABLE_FILE_BYTES = 500 * 1024 * 1024

/**
 * Imports rows from an Excel (.xlsx) or CSV file from the user's computer. A big file may still be
 * loading when this answers (`running`); with `onRows` it waits for the end.
 */
export const importUploadedFile = async (
  id: string,
  body: {
    file: File
    mapping: Array<{ columnKey: string; sourceField: string }>
    mode: DataTableImportMode
    sheetName?: string
  },
  onRows?: (rows: number) => void,
) => {
  const form = new FormData()
  form.append('file', body.file)
  form.append('mode', body.mode)
  form.append('mapping', JSON.stringify(body.mapping))
  if (body.sheetName) form.append('sheetName', body.sheetName)
  const result = await request<DataTableImportResult>(
    { data: form, method: 'POST', url: `${BASE_URL}/${id}/import-file` },
    'Import failed.',
  )
  return onRows ? followImport(id, result, onRows) : result
}
