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
  page?: number
  pageSize?: number
}

export async function queryItems(repositoryId: string, query: ItemQuery = {}): Promise<ItemPage> {
  const page = query.page ?? 1
  const pageSize = query.pageSize ?? 25
  const search = query.search?.trim()
  const { data } = await api.post(`/repositories/${repositoryId}/items/query`, {
    search: search || undefined,
    page,
    pageSize,
  })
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
export function itemSummary(item: RepositoryItem): string {
  const date = item.documentDate ? formatDate(item.documentDate) : ''
  return [item.documentType, item.supplier, date].filter(Boolean).join(' · ')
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
