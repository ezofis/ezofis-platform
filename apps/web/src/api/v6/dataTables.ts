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

export type DataTableColumn = {
  /** TABLE columns: the inner columns of each nested row (their sourceField is a nested record field). */
  columns?: DataTableColumn[] | null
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
  skipped: number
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
  rowCount: number
  /** The first few records, field name → value. */
  sampleRows?: Array<Record<string, null | string>>
}
export type DataTableUpsert = {
  access: DataTableAccess[]
  columns: DataTableColumn[]
  description: string
  name: string
  source: DataTableSource
}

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

export const updateDataTable = (id: string, body: DataTableUpsert) =>
  request<DataTable>(
    { data: body, method: 'PUT', url: `${BASE_URL}/${id}` },
    'Could not save the table.',
  )

export const deleteDataTable = (id: string) =>
  request<void>(
    { method: 'DELETE', url: `${BASE_URL}/${id}` },
    'Could not delete the table.',
  )

export const syncDataTable = (id: string) =>
  request<DataTable>(
    { method: 'POST', url: `${BASE_URL}/${id}/sync` },
    'Sync failed.',
  )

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

export const importDataTableRows = (
  id: string,
  body: {
    mapping: Array<{ columnKey: string; sourceField: string }>
    mode: DataTableImportMode
    source: DataTableSource
  },
) =>
  request<DataTableImportResult>(
    { data: body, method: 'POST', url: `${BASE_URL}/${id}/import` },
    'Import failed.',
  )

export const listDataTableRows = (id: string, query: DataTableRowQuery) =>
  request<DataTableRowPage>(
    { method: 'GET', params: query, url: `${BASE_URL}/${id}/rows` },
    'Could not load rows.',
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

/** Imports rows from an Excel (.xlsx) or CSV file from the user's computer. */
export const importUploadedFile = (
  id: string,
  body: {
    file: File
    mapping: Array<{ columnKey: string; sourceField: string }>
    mode: DataTableImportMode
    sheetName?: string
  },
) => {
  const form = new FormData()
  form.append('file', body.file)
  form.append('mode', body.mode)
  form.append('mapping', JSON.stringify(body.mapping))
  if (body.sheetName) form.append('sheetName', body.sheetName)
  return request<DataTableImportResult>(
    { data: form, method: 'POST', url: `${BASE_URL}/${id}/import-file` },
    'Import failed.',
  )
}
