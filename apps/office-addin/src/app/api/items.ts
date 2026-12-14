import { api } from './client'

/** One document in a repository, as `POST /api/repositories/{id}/items/query` lists it. Only the fields the add-in uses. */
export interface RepositoryItem {
  id: string
  fileName: string | null
  fileVersion: number | null
  documentType: string | null
  supplier: string | null
  status: string | null
  documentDate: string | null
  hasFilePath: boolean
  /** The repository's own fields, keyed by camelCase column name. */
  fields: Record<string, unknown> | null
}

export interface ItemPage {
  items: RepositoryItem[]
  page: number
  pageSize: number
  /** -1 when the API skipped counting. */
  totalCount: number
}

export interface ItemQuery {
  search?: string
  /** Exact-match filters keyed by field name, e.g. { Supplier: ['Velotics Inc.'] }. */
  filters?: Record<string, string[]>
  /** yyyy-MM-dd; applies to the repository's document date. */
  dateFrom?: string
  dateTo?: string
  page?: number
  pageSize?: number
}

/** The request body for `POST …/items/query`. Empty parts are left out. */
export function itemQueryBody(query: ItemQuery = {}) {
  const search = query.search?.trim()
  const filters = Object.fromEntries(Object.entries(query.filters ?? {}).filter(([, values]) => values.length > 0))
  return {
    search: search || undefined,
    filters: Object.keys(filters).length ? filters : undefined,
    dateFrom: query.dateFrom || undefined,
    dateTo: query.dateTo || undefined,
    page: query.page ?? 1,
    pageSize: query.pageSize ?? 25,
  }
}

export async function queryItems(repositoryId: string, query: ItemQuery = {}): Promise<ItemPage> {
  const body = itemQueryBody(query)
  const { page, pageSize } = body
  const { data } = await api.post(`/repositories/${repositoryId}/items/query`, body)
  return {
    items: Array.isArray(data?.data) ? (data.data as RepositoryItem[]) : [],
    page: typeof data?.page === 'number' ? data.page : page,
    pageSize: typeof data?.pageSize === 'number' ? data.pageSize : pageSize,
    totalCount: typeof data?.totalCount === 'number' ? data.totalCount : -1,
  }
}

/** True when another page may exist after `page`. */
export function hasMorePages(page: ItemPage): boolean {
  if (page.totalCount >= 0) return page.page * page.pageSize < page.totalCount
  return page.items.length === page.pageSize
}

/** The short line under a result: type, supplier, date (dd-MM-yyyy). Empty parts are left out. */
/**
 * The line under a result (guide §4.13): Type · Supplier (or `place`, e.g. the repository, when there is none) · PO ·
 * DD-MM-YYYY, empty parts left out.
 */
export function itemSummary(item: RepositoryItem, place = ''): string {
  const date = item.documentDate ? formatDate(item.documentDate) : ''
  return [item.documentType, item.supplier || place, poNumberOf(item.fields), date].filter(Boolean).join(' · ')
}

/** The PO number among the repository's own fields (poNumber, PONo, purchaseOrderNumber, …), or ''. */
export function poNumberOf(fields: Record<string, unknown> | null): string {
  for (const [key, value] of Object.entries(fields ?? {})) {
    if (/^(po|purchase_?order)_?(number|no|num)?$/i.test(key) && value !== null && String(value).trim()) return String(value).trim()
  }
  return ''
}

export function formatDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso)
  return match ? `${match[3]}-${match[2]}-${match[1]}` : ''
}

export interface DownloadLink {
  url: string
  fileName: string
  expiresAt: string
}

/**
 * A signed link to the document's file, valid about 15 minutes, that needs no sign-in.
 * Outlook fetches attachments itself, so it can't send our bearer token: this link is what makes "attach" possible.
 */
export async function createDownloadLink(repositoryId: string, itemId: string): Promise<DownloadLink> {
  const { data } = await api.post('/files/download-links', {
    target: { kind: 'document', repository_id: repositoryId, item_id: itemId },
  })
  if (typeof data?.url !== 'string') throw new Error('EZOFIS did not return a download link.')
  return { url: data.url, fileName: String(data.file_name ?? 'document'), expiresAt: String(data.expires_at ?? '') }
}

/**
 * The file itself (`GET …/items/{itemId}/file?disposition=attachment`), for opening it in Word. The server checks the
 * user's download permission and serves PII folders redacted, as the web app does.
 */
export async function downloadItemFile(repositoryId: string, itemId: string): Promise<ArrayBuffer> {
  const { data } = await api.get<ArrayBuffer>(`/repositories/${repositoryId}/items/${itemId}/file`, {
    params: { disposition: 'attachment' },
    responseType: 'arraybuffer',
    timeout: 120_000,
  })
  return data
}

/** One document's stored values (`GET …/items/{itemId}`): file name, current version and the field values. */
export interface ItemDetail {
  fileName: string
  /** Current version number; 0 when EZOFIS does not say. */
  version: number
  /** Column name → value, as stored. */
  fields: Record<string, unknown>
}

export async function getItemDetail(repositoryId: string, itemId: string): Promise<ItemDetail> {
  const { data } = await api.get(`/repositories/${repositoryId}/items/${itemId}`)
  const fields = (data?.fields ?? {}) as Record<string, unknown>
  const raw = Object.entries(fields).find(([k]) => /^file_?version$/i.test(k))?.[1]
  const version = Number(raw ?? 0)
  return { fileName: String(data?.fileName ?? ''), version: Number.isFinite(version) ? version : 0, fields }
}

/** One panel of V6's Document Details: EZOFIS's own title and its label/value rows, in EZOFIS's order. */
export interface DetailSection {
  key: string
  title: string
  rows: { label: string; value: string }[]
}

/**
 * What V6's Document Details shows for an item (`GET …/items/{itemId}/workspace`, read the way V6 reads it in
 * `buildInfoCards`): a card per section with the section's title and its rows, nothing added or renamed here. The
 * folder's TABLE fields (`tables`) are tables, not rows, so they are left out as there; rows with no value are left out.
 */
export async function getItemSections(repositoryId: string, itemId: string): Promise<DetailSection[]> {
  const { data } = await api.get(`/repositories/${repositoryId}/items/${itemId}/workspace`)
  if (Array.isArray(data?.infoCards) && data.infoCards.length) {
    return (data.infoCards as { id?: string; title?: string; rows?: { label?: string; value?: unknown }[] }[])
      .map((c, i) => ({ key: c.id ?? `card-${i}`, title: String(c.title ?? ''), rows: (c.rows ?? []).map((r) => ({ label: String(r.label ?? ''), value: String(r.value ?? '') })) }))
      .filter((c) => c.rows.length > 0)
  }
  const sections: { sectionKey?: string; title?: string; fields?: { key?: string; label?: string; value?: unknown }[] | null }[] = Array.isArray(data?.DetailsRow) ? data.DetailsRow : []
  return sections
    .filter((section) => section.sectionKey !== 'tables' && Array.isArray(section.fields) && section.fields.length > 0)
    .map((section, i) => ({
      key: section.sectionKey || `section-${i}`,
      title: section.title || section.sectionKey || `Section ${i + 1}`,
      rows: (section.fields ?? [])
        .filter((f) => f && f.value !== null && f.value !== undefined && f.value !== '')
        .map((f) => ({ label: f.label || f.key || '-', value: String(f.value) })),
    }))
    .filter((section) => section.rows.length > 0)
}

/** One version of a document (`GET …/items/{itemId}/versions`, as V6's version panel uses). */
export interface ItemVersion {
  id: string
  fileName: string
  versionNumber: number
  /** When it was uploaded (ISO), if EZOFIS says. */
  createdAt: string | null
  /** Who uploaded it: EZOFIS gives the user's email. */
  createdBy: string | null
}

/** The document's version family (same folder, same base name), newest last as EZOFIS orders it. */
export async function getItemVersions(repositoryId: string, itemId: string): Promise<ItemVersion[]> {
  const { data } = await api.get(`/repositories/${repositoryId}/items/${itemId}/versions`)
  const rows: Record<string, unknown>[] = Array.isArray(data?.versions) ? data.versions : []
  return rows.map((row) => ({
    id: String(row.id ?? ''),
    fileName: String(row.fileName ?? ''),
    versionNumber: Number(row.versionNumber) || 1,
    createdAt: typeof row.createdAtUtc === 'string' ? row.createdAtUtc : null,
    createdBy: typeof row.createdBy === 'string' && row.createdBy.trim() ? row.createdBy.trim() : null,
  }))
}

/** A field the repository's documents can be filtered on (`GET …/items/filter-fields`). */
export interface FilterField {
  name: string
  sqlColumnName: string
  dataType: string | null
}

export async function getFilterFields(repositoryId: string): Promise<FilterField[]> {
  const { data } = await api.get(`/repositories/${repositoryId}/items/filter-fields`)
  const fields: FilterField[] = Array.isArray(data?.fields) ? data.fields : []
  // File internals are not useful as filters. Date fields are kept: each gets a date-range pill (V6).
  return fields.filter((f) => f.name && !/^(file|storage|ocr|ai)/i.test(f.sqlColumnName ?? ''))
}

export function isDateType(dataType: string | null | undefined): boolean {
  return /date|time/i.test(dataType ?? '')
}

/** The values a field has in this repository, with how many documents have each (`GET …/items/facets/{field}`). */
export interface FacetValue {
  value: string
  count: number
}

/** The values of a choice field with their counts (`GET …/items/facets/{field}`), sorted by name. */
export async function getFacets(repositoryId: string, fieldName: string): Promise<FacetValue[]> {
  const { data } = await api.get(`/repositories/${repositoryId}/items/facets/${encodeURIComponent(fieldName)}`, {
    params: { limit: 100 },
  })
  // The API gives the most used values first; the sheet lists them by name, as in the prototype.
  return (Array.isArray(data) ? (data as FacetValue[]) : [])
    .filter((f) => f.value !== '')
    .sort((a, b) => String(a.value).localeCompare(String(b.value), undefined, { sensitivity: 'base', numeric: true }))
}

/** File type for the result icon: PDFs red, emails blue, everything else as a document. */
export function fileKind(fileName: string | null): 'pdf' | 'mail' | 'doc' {
  const name = (fileName ?? '').toLowerCase()
  if (name.endsWith('.pdf')) return 'pdf'
  if (name.endsWith('.msg') || name.endsWith('.eml')) return 'mail'
  return 'doc'
}

/* ---------- searching all repositories ---------- */

/** A result row with the repository it came from (Find can search every repository at once). */
export type FoundItem = RepositoryItem & { repositoryId: string; repositoryName: string }

function camel(name: string): string {
  return name ? name[0]!.toLowerCase() + name.slice(1) : name
}

/** A field's value on a result row: the repository's own fields are keyed by camelCase column name. */
export function itemFieldValue(item: RepositoryItem, field: Pick<FilterField, 'name' | 'sqlColumnName'>): string {
  const key = camel(field.sqlColumnName || field.name)
  const top = (item as unknown as Record<string, unknown>)[key]
  const value = top ?? item.fields?.[key] ?? item.fields?.[field.sqlColumnName] ?? item.fields?.[field.name]
  return value === null || value === undefined ? '' : String(value)
}

/** Results from several repositories, newest document first. */
export function mergeNewestFirst(lists: FoundItem[][]): FoundItem[] {
  return lists.flat().sort((a, b) => (a.documentDate ?? '') < (b.documentDate ?? '') ? 1 : -1)
}

/** Runs tasks with at most `limit` running at once, keeping their order. */
export async function runLimited<T>(tasks: (() => Promise<T>)[], limit: number): Promise<PromiseSettledResult<T>[]> {
  const results: PromiseSettledResult<T>[] = new Array(tasks.length)
  let next = 0
  async function worker() {
    while (next < tasks.length) {
      const i = next++
      try {
        results[i] = { status: 'fulfilled', value: await tasks[i]!() }
      } catch (reason) {
        results[i] = { status: 'rejected', reason }
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker))
  return results
}

/** A saved document's status (`GET …/items/{itemId}`), for the Done screen's Status pill. Empty when it has none. */
export async function getItemStatus(repositoryId: string, itemId: string): Promise<string> {
  const { data } = await api.get(`/repositories/${repositoryId}/items/${itemId}`)
  const fields = (data?.fields ?? {}) as Record<string, unknown>
  const status = data?.status ?? fields.status ?? fields.Status ?? fields.displayStatus
  return status === null || status === undefined ? '' : String(status)
}
